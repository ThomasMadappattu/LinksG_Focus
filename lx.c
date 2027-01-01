/* lx.c - page scripts, plugins and focused reading for Links
 * Part of Links Focus, a modified version of Links 2.30. GPL, like Links itself.
 *
 * How it fits together:
 *  - Links asks jsint_get_source() for the text of a page before laying it out.
 *    Here that text is first run through the page's own scripts (one QuickJS
 *    context per page) and then through the plugins (one shared context).
 *    Both give back plain HTML, so the layout code is unchanged.
 *  - Elements that scripts listen to carry an lxid attribute. When such a link or
 *    button is activated, the script runs and the page is laid out again.
 *  - plugin://name/path addresses are answered by plugins.
 */
#include "links.h"
#include "lx.h"
#include "quickjs/quickjs.h"
#include <zlib.h>
#include <dirent.h>
#include <signal.h>
#ifdef __CYGWIN__
#include <sys/cygwin.h>
#endif

#ifndef O_BINARY
#define O_BINARY 0
#endif

#include "lxrt.inc"

#define PAGE_MEMORY	(192 * 1024 * 1024)
#define PLUGIN_MEMORY	(512 * 1024 * 1024)
#define SCRIPT_MS	5000		/* longest single run of a page script */
#define PLUGIN_MS	30000
#define LIVE_MS		15000		/* timers stop this long after the last user action */
#define SCRIPT_WAIT_MS	10000		/* stop waiting for slow external scripts */
#define MAX_PAGE	(16 * 1024 * 1024)
#define MAX_AUTO_NAV	8

int lx_bars = 1;
static int lx_width = 800;
static int lx_back;

struct lx_vm {
	JSRuntime *rt;
	JSContext *cx;
	JSValue entry;
	uttime deadline;
	int depth;
	int failed;			/* the last call ended with an error */
	struct lx_page *page;		/* NULL for the plugin host */
};

struct lx_page {
	struct lx_vm vm;		/* vm.cx is NULL when the page has no scripts */
	struct f_data_c *fd;
	unsigned char *url;
	unsigned char *raw;		/* page before plugins */
	unsigned char *html;		/* what Links lays out, or NULL for the original */
	int cp;				/* character set of the original page */
	struct timer *timer, *render_timer, *nav_timer, *skip_timer;
	int nav_mode;
	unsigned char *nav_url, *nav_body;
	uttime started, user_time, last_render;
	int gesture, from_back, alerts;
};

struct lx_req {				/* a request made by a script */
	list_entry_1st
	struct lx_vm *vm;
	int id;
	struct object_request *rq;
	struct timer *timer;
	list_entry_last
};
static struct list_head lx_reqs = { &lx_reqs, &lx_reqs };

struct lx_store {
	list_entry_1st
	unsigned char *origin, *data;
	list_entry_last
};
static struct list_head lx_stores = { &lx_stores, &lx_stores };

static struct lx_vm plug;
static unsigned char *plugin_dir;	/* the user's plugins */

static void lx_after(struct lx_page *p);
static void lx_render(void *p_);
static void lx_redraw(struct f_data_c *fd);

/* ------------------------------------------------------------------ helpers */

static void lx_log(const char *s)
{
	unsigned char *f;
	FILE *h;
	if (!links_home || !getenv("LINKS_LOG")) return;
	f = stracpy(links_home);
	add_to_strn(&f, cast_uchar "log.txt");
	if ((h = fopen(cast_const_char f, "a"))) {
		fprintf(h, "%s\n", s);
		fclose(h);
	}
	mem_free(f);
}

static int is_plugin_url(unsigned char *u)
{
	return u && !casecmp(u, cast_uchar "plugin://", 9);
}

static int is_web_url(unsigned char *u)
{
	return u && (!casecmp(u, cast_uchar "http://", 7) || !casecmp(u, cast_uchar "https://", 8));
}

static struct session *lx_ses;
static struct session *cur_ses(void)
{
	struct session *s;
	struct list_head *l;
	foreach(struct session, s, l, sessions) if (s == lx_ses) return s;
	if (list_empty(sessions)) return NULL;
	return list_struct(sessions.next, struct session);
}

static JSValue js_str(JSContext *c, const unsigned char *s)
{
	return JS_NewString(c, s ? cast_const_char s : "");
}

static unsigned char *js_dup(JSContext *c, JSValueConst v)	/* always returns a string */
{
	const char *s = JS_ToCString(c, v);
	unsigned char *r = stracpy(cast_uchar(s ? s : ""));
	if (s) JS_FreeCString(c, s);
	return r;
}

static int on_interrupt(JSContext *c, void *vm_)
{
	struct lx_vm *vm = vm_;
	return get_time() > vm->deadline && vm->deadline;
}

static void log_exception(struct lx_vm *vm)
{
	JSValue e = JS_GetException(vm->cx), st;
	unsigned char *s = js_dup(vm->cx, e), *t;
	add_to_strn(&s, cast_uchar "\n");
	st = JS_IsObject(e) ? JS_GetPropertyStr(vm->cx, e, "stack") : JS_UNDEFINED;
	if (JS_IsString(st)) {
		t = js_dup(vm->cx, st);
		add_to_strn(&s, t);
		mem_free(t);
	}
	lx_log(cast_const_char s);
	mem_free(s);
	JS_FreeValue(vm->cx, st);
	JS_FreeValue(vm->cx, e);
}

static void vm_enter(struct lx_vm *vm)
{
	if (!vm->depth++) vm->deadline = get_time() + (vm->page ? SCRIPT_MS : PLUGIN_MS);
	JS_UpdateStackTop(vm->rt);
}

static void vm_leave(struct lx_vm *vm)
{
	if (vm->depth == 1) {
		JSContext *c;
		int r, n = 0;
		while ((r = JS_ExecutePendingJob(vm->rt, &c)) != 0) {
			if (r < 0) log_exception(vm), vm->failed = 1;
			if (get_time() > vm->deadline || ++n > 200000) break;
		}
		vm->deadline = 0;
	}
	vm->depth--;
}

/* argv is freed; the result must be freed by the caller */
static JSValue vm_call(struct lx_vm *vm, int argc, JSValue *argv)
{
	JSValue r;
	int i;
	vm->failed = 0;
	vm_enter(vm);
	r = JS_Call(vm->cx, vm->entry, JS_UNDEFINED, argc, (JSValueConst *)argv);
	if (JS_IsException(r)) {
		log_exception(vm);
		vm->failed = 1;
		r = JS_UNDEFINED;
	}
	for (i = 0; i < argc; i++) JS_FreeValue(vm->cx, argv[i]);
	vm_leave(vm);
	return r;
}

/* ------------------------------------------ functions both kinds of script use */

#define FN(name) static JSValue name(JSContext *c, JSValueConst self, int argc, JSValueConst *argv)
#define VM ((struct lx_vm *)JS_GetContextOpaque(c))

FN(n_log)
{
	unsigned char *s = js_dup(c, argv[0]);
	lx_log(cast_const_char s);
	mem_free(s);
	return JS_UNDEFINED;
}

FN(n_resolve)
{
	unsigned char *b = js_dup(c, argv[0]), *u = js_dup(c, argv[1]), *r;
	JSValue v;
	if (parse_url(b, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL) || !strchr(cast_const_char b, ':')) {
		mem_free(b); mem_free(u);	/* join_urls() stops the program on a bad base */
		return JS_NULL;
	}
	r = strcmp(cast_const_char b, cast_const_char u) ? join_urls(b, u) : NULL;
	if (!r) r = stracpy(u);
	if (is_web_url(r) || is_plugin_url(r)) {	/* give "http://host" a path */
		unsigned char *q = cast_uchar strstr(cast_const_char r, "//") + 2;
		size_t n = strcspn(cast_const_char q, "/?#");
		if (q[n] != '/') {
			unsigned char *x = memacpy(r, q + n - r);
			add_to_strn(&x, cast_uchar "/");
			add_to_strn(&x, q + n);
			mem_free(r);
			r = x;
		}
	}
	v = js_str(c, r);
	mem_free(b); mem_free(u); mem_free(r);
	return v;
}

FN(n_utf8)
{
	size_t n;
	uint8_t *b = JS_GetArrayBuffer(c, &n, argv[0]);
	if (!b) return JS_EXCEPTION;
	if (n >= 3 && b[0] == 0xef && b[1] == 0xbb && b[2] == 0xbf) b += 3, n -= 3;
	return JS_NewStringLen(c, (const char *)b, n);
}

FN(n_run)
{
	size_t n;
	const char *s = JS_ToCStringLen(c, &n, argv[0]);
	unsigned char *f = js_dup(c, argv[1]);
	JSValue r = s ? JS_Eval(c, s, n, cast_const_char f, JS_EVAL_TYPE_GLOBAL) : JS_EXCEPTION;
	if (s) JS_FreeCString(c, s);
	mem_free(f);
	return r;
}

FN(n_func)		/* function (event) { code } for onclick="" and similar */
{
	unsigned char *s = stracpy(cast_uchar "(function (event) {"), *b = js_dup(c, argv[0]);
	JSValue r;
	add_to_strn(&s, b);
	add_to_strn(&s, cast_uchar "\n})");
	r = JS_Eval(c, cast_const_char s, strlen(cast_const_char s), "handler", JS_EVAL_TYPE_GLOBAL);
	mem_free(s); mem_free(b);
	return r;
}

FN(n_random)
{
	int32_t n;
	uint8_t buf[65536];
	int i = 0, h;
	if (JS_ToInt32(c, &n, argv[0]) || n < 0 || n > (int)sizeof buf) return JS_ThrowRangeError(c, "too many random bytes");
	h = open("/dev/urandom", O_RDONLY);
	while (h >= 0 && i < n) {
		int r = (int)read(h, buf + i, n - i);
		if (r <= 0) break;
		i += r;
	}
	if (h >= 0) close(h);
	if (i < n) return JS_ThrowPlainError(c, "no random source");
	return JS_NewArrayBufferCopy(c, buf, n);
}

/* ---- requests ---- */

static void req_free(struct lx_req *r)
{
	del_from_list(r);
	if (r->timer) kill_timer(r->timer);
	if (r->rq) {
		r->rq->upcall = NULL;
		release_object(&r->rq);
	}
	mem_free(r);
}

static void req_deliver(void *r_)
{
	struct lx_req *r = r_;
	struct lx_vm *vm = r->vm;
	JSContext *c = vm->cx;
	JSValue o = JS_NewObject(c), a[4];
	struct cache_entry *ce = r->rq ? r->rq->ce : NULL;
	int id = r->id, n = 0;
	unsigned char *s = NULL;
	size_t len = 0;
	r->timer = NULL;
	if (!r->rq || !ce || (r->rq->state != O_OK && r->rq->state != O_INCOMPLETE)) {
		JS_SetPropertyStr(c, o, "error", JS_NewString(c, "Network error"));
	} else {
		get_file_by_term(NULL, ce, &s, &len, NULL);
		JS_SetPropertyStr(c, o, "status", JS_NewInt32(c, ce->http_code > 0 ? ce->http_code : 200));
		JS_SetPropertyStr(c, o, "url", js_str(c, r->rq->url));
		JS_SetPropertyStr(c, o, "head", js_str(c, ce->head));
		JS_SetPropertyStr(c, o, "body", JS_NewArrayBufferCopy(c, s ? s : cast_uchar "", s ? len : 0));
	}
	req_free(r);
	a[n++] = JS_NewString(c, "loaded");
	if (vm->page) a[n++] = JS_NULL;		/* form values are not needed here */
	a[n++] = JS_NewInt32(c, id);
	a[n++] = o;
	JS_FreeValue(c, vm_call(vm, n, a));
	if (vm->page) lx_after(vm->page);
}

static void req_done(struct object_request *rq, void *r_)
{
	struct lx_req *r = r_;
	if (rq->state == O_WAITING || rq->state == O_LOADING) return;
	if (!r->timer) r->timer = install_timer(0, req_deliver, r);
}

static int simple_type(unsigned char *t)	/* types a page may send to another site */
{
	return !casecmp(t, cast_uchar "application/x-www-form-urlencoded", 33) || !casecmp(t, cast_uchar "text/plain", 10) || !casecmp(t, cast_uchar "multipart/form-data", 19);
}

static int same_host(unsigned char *a, unsigned char *b)	/* same scheme, host and port */
{
	unsigned char *x = get_host_name(a), *y = get_host_name(b);
	int r = x && y && !casestrcmp(x, y) && get_port(a) == get_port(b) && (upcase(a[4]) == 'S') == (upcase(b[4]) == 'S');
	if (x) mem_free(x);
	if (y) mem_free(y);
	return r;
}

/* request(id, url, method, body, type) */
FN(n_request)
{
	struct lx_vm *vm = VM;
	struct lx_req *r;
	int32_t id;
	unsigned char *url = js_dup(c, argv[1]), *method = js_dup(c, argv[2]), *type = js_dup(c, argv[4]), *q;
	unsigned char *from = vm->page ? vm->page->url : NULL;
	int post = !strcmp(cast_const_char method, "POST"), ok = 0;
	struct session *ses = vm->page ? vm->page->fd->ses : cur_ses();
	JS_ToInt32(c, &id, argv[0]);
	if (!is_web_url(url) && !(vm->page && !casecmp(url, cast_uchar "data:", 5))) goto end;
	if (!post && strcmp(cast_const_char method, "GET") && strcmp(cast_const_char method, "HEAD")) goto end;
	if ((q = cast_uchar strchr(cast_const_char url, '#'))) *q = 0;
	if (strchr(cast_const_char url, POST_CHAR)) goto end;
	if (post) {
		size_t n, i;
		const char *b = JS_IsNull(argv[3]) || JS_IsUndefined(argv[3]) ? NULL : JS_ToCStringLen(c, &n, argv[3]);
		unsigned char *hex;
		if (!b) n = 0;
		type[strcspn(cast_const_char type, "\r\n")] = 0;
		if (vm->page && !same_host(from, url) && !simple_type(type)) {
			if (b) JS_FreeCString(c, b);
			goto end;
		}
		if (n > 8 * 1024 * 1024) {
			JS_FreeCString(c, b);
			goto end;
		}
		hex = mem_alloc(n * 2 + 1);
		for (i = 0; i < n; i++) sprintf(cast_char(hex + i * 2), "%02x", (unsigned char)b[i]);
		hex[n * 2] = 0;
		{
			unsigned char pc[2] = { POST_CHAR, 0 };
			add_to_strn(&url, pc);
		}
		add_to_strn(&url, type);
		add_to_strn(&url, cast_uchar "\n");
		add_to_strn(&url, hex);
		mem_free(hex);
		if (b) JS_FreeCString(c, b);
	}
	r = mem_calloc(sizeof(struct lx_req));
	r->vm = vm;
	r->id = id;
	add_to_list(lx_reqs, r);
	request_object(ses ? ses->term : NULL, url, from, PRI_IMG, post ? NC_RELOAD : NC_CACHE, 0, req_done, r, &r->rq);
	if (r->rq) r->rq->dont_print_error = 1;
	else if (!r->timer) r->timer = install_timer(0, req_deliver, r);
	ok = 1;
	end:
	mem_free(url); mem_free(method); mem_free(type);
	return JS_NewBool(c, ok);
}

/* --------------------------------------------- functions for page scripts only */

FN(n_navigate)		/* navigate(url, mode, body): 0 go, 1 replace, 2 reload, 3 back, 4 forward, 5 POST */
{
	struct lx_page *p = VM->page;
	int32_t mode;
	JS_ToInt32(c, &mode, argv[1]);
	if (p->nav_url) mem_free(p->nav_url);
	if (p->nav_body) mem_free(p->nav_body), p->nav_body = NULL;
	p->nav_url = js_dup(c, argv[0]);
	if (mode == 5) p->nav_body = js_dup(c, argv[2]);
	p->nav_mode = mode;
	return JS_UNDEFINED;		/* carried out by lx_after() */
}

FN(n_cookies)
{
	unsigned char *url = VM->page->url, *s;
	int l = 0;
	JSValue r = JS_UNDEFINED;
	if (!is_web_url(url)) return js_str(c, NULL);
	if (argc > 1) {
		s = js_dup(c, argv[1]);
		s[strcspn(cast_const_char s, "\r\n")] = 0;
		set_script_cookie(url, s);
		mem_free(s);
	} else {
		s = init_str();
		add_cookies_x(&s, &l, url, 1);
		if (l > 8) {
			s[l - 2] = 0;		/* drop "Cookie: " and the line end */
			r = js_str(c, s + 8);
		} else r = js_str(c, NULL);
		mem_free(s);
	}
	return r;
}

FN(n_storage)
{
	unsigned char *o = js_dup(c, argv[0]);
	struct lx_store *s;
	struct list_head *l;
	JSValue r = js_str(c, NULL);
	foreach(struct lx_store, s, l, lx_stores) if (!strcmp(cast_const_char s->origin, cast_const_char o)) goto found;
	if (argc < 2) goto end;
	s = mem_calloc(sizeof(struct lx_store));
	s->origin = stracpy(o);
	add_to_list(lx_stores, s);
	found:
	if (argc < 2) {
		JS_FreeValue(c, r);
		r = js_str(c, s->data);
	} else {
		unsigned char *d = js_dup(c, argv[1]);
		if (strlen(cast_const_char d) > 5 * 1024 * 1024) mem_free(d);
		else {
			if (s->data) mem_free(s->data);
			s->data = d;
		}
	}
	end:
	mem_free(o);
	return r;
}

static void show_message(struct session *ses, unsigned char *title, unsigned char *text)
{
	unsigned char *t, *x;
	if (!ses) return;
	t = convert(utf8_table, term_charset(ses->term), title, NULL);
	x = convert(utf8_table, term_charset(ses->term), text, NULL);
	msg_box(ses->term, getml(t, x, NULL), t, AL_LEFT, x, MSG_BOX_END, NULL, 1, TEXT_(T_OK), msg_box_null, B_ENTER | B_ESC);
}

FN(n_alert)
{
	struct lx_page *p = VM->page;
	unsigned char *s;
	if (p->alerts++ >= 3) return JS_UNDEFINED;
	s = js_dup(c, argv[0]);
	if (strlen(cast_const_char s) > 500) s[500] = 0;
	show_message(p->fd->ses, cast_uchar "Message from the page", s);
	mem_free(s);
	return JS_UNDEFINED;
}

static int plugins_allow_script(unsigned char *url, unsigned char *page)
{
	JSValue a[3], r;
	int ok;
	if (!plug.cx) return 1;
	a[0] = JS_NewString(plug.cx, "script");
	a[1] = js_str(plug.cx, url);
	a[2] = js_str(plug.cx, page);
	r = vm_call(&plug, 3, a);
	ok = JS_ToBool(plug.cx, r);
	JS_FreeValue(plug.cx, r);
	return ok;
}

FN(n_allow_script)
{
	unsigned char *u = js_dup(c, argv[0]);
	int ok = plugins_allow_script(u, VM->page->url);
	mem_free(u);
	return JS_NewBool(c, ok);
}

/* ------------------------------------------------- functions for plugins only */

static unsigned char *native_path(unsigned char *p)	/* frees p */
{
	unsigned char *q;
	if (!casecmp(p, cast_uchar "file://", 7)) {
		q = init_str();
		{
			int l = 0;
			add_conv_str(&q, &l, p + 7, (int)strlen(cast_const_char(p + 7)), -2);
		}
		mem_free(p);
		p = q;
	}
#ifdef __CYGWIN__
	if (p[0] == '/' && p[1] && p[2] == ':') memmove(p, p + 1, strlen(cast_const_char p));
	if (p[0] && (p[1] == ':' || p[0] == '\\')) {
		char *u = cygwin_create_path(CCP_WIN_A_TO_POSIX | CCP_ABSOLUTE, p);
		if (u) {
			mem_free(p);
			p = stracpy(cast_uchar u);
			free(u);
		}
	}
#endif
	if (p[0] == '~' && (p[1] == '/' || !p[1]) && getenv("HOME")) {
		q = stracpy(cast_uchar getenv("HOME"));
		add_to_strn(&q, p + 1);
		mem_free(p);
		p = q;
	}
	return p;
}
#define ARG_PATH(i) native_path(js_dup(c, argv[i]))

FN(n_path)
{
	unsigned char *p = ARG_PATH(0);
	JSValue r = js_str(c, p);
	mem_free(p);
	return r;
}

FN(n_show_path)		/* a path the way people write it on this system */
{
	unsigned char *p = ARG_PATH(0);
	JSValue r;
#ifdef __CYGWIN__
	unsigned char *w = win_path(p);
	mem_free(p);
	p = w;
#endif
	r = js_str(c, p);
	mem_free(p);
	return r;
}

static unsigned char *slurp(unsigned char *path, size_t *len, size_t max)
{
	struct stat st;
	unsigned char *b;
	size_t n = 0;
	int h = open(cast_const_char path, O_RDONLY | O_BINARY);
	if (h < 0) return NULL;
	if (fstat(h, &st) || !S_ISREG(st.st_mode) || (uintmax_t)st.st_size > max) {
		close(h);
		return NULL;
	}
	b = mem_alloc((size_t)st.st_size + 1);
	while (n < (size_t)st.st_size) {
		ssize_t r = read(h, b + n, (size_t)st.st_size - n);
		if (r <= 0) break;
		n += r;
	}
	close(h);
	b[n] = 0;
	*len = n;
	return b;
}

FN(n_read_file)
{
	unsigned char *p = ARG_PATH(0), *b;
	size_t n;
	JSValue r = JS_NULL;
	if ((b = slurp(p, &n, 64 * 1024 * 1024))) {
		size_t skip = n >= 3 && !memcmp(b, "\xef\xbb\xbf", 3) ? 3 : 0;
		r = JS_NewStringLen(c, cast_const_char(b + skip), n - skip);
		mem_free(b);
	}
	mem_free(p);
	return r;
}

FN(n_read_bytes)
{
	unsigned char *p = ARG_PATH(0), *b;
	size_t n;
	JSValue r = JS_NULL;
	if ((b = slurp(p, &n, 64 * 1024 * 1024))) {
		r = JS_NewArrayBufferCopy(c, b, n);
		mem_free(b);
	}
	mem_free(p);
	return r;
}

static void make_dirs(unsigned char *path)
{
	unsigned char *q;
	for (q = path + 1; *q; q++) if (*q == '/') {
		*q = 0;
		mkdir(cast_const_char path, 0700);
		*q = '/';
	}
}

FN(n_write_file)	/* writes a temporary file, then renames it into place */
{
	unsigned char *p = ARG_PATH(0), *t = stracpy(p);
	const char *s = NULL;
	uint8_t *b;
	size_t n = 0, i = 0;
	int h, ok = 0;
	if (JS_IsString(argv[1])) b = (uint8_t *)(s = JS_ToCStringLen(c, &n, argv[1]));
	else b = JS_GetArrayBuffer(c, &n, argv[1]);
	add_to_strn(&t, cast_uchar ".new");
	make_dirs(p);
	if (b && (h = open(cast_const_char t, O_WRONLY | O_CREAT | O_TRUNC | O_BINARY, 0600)) >= 0) {
		while (i < n) {
			ssize_t r = write(h, b + i, n - i);
			if (r <= 0) break;
			i += r;
		}
		ok = !close(h) && i == n && !rename(cast_const_char t, cast_const_char p);
		if (!ok) unlink(cast_const_char t);
	}
	if (s) JS_FreeCString(c, s);
	if (JS_HasException(c)) JS_FreeValue(c, JS_GetException(c));
	mem_free(p); mem_free(t);
	return JS_NewBool(c, ok);
}

FN(n_read_dir)		/* -> [{name, dir, size, time}] or null */
{
	unsigned char *p = ARG_PATH(0);
	DIR *d = opendir(cast_const_char p);
	struct dirent *e;
	JSValue r = JS_NULL;
	uint32_t n = 0;
	if (d) {
		r = JS_NewArray(c);
		while ((e = readdir(d)) && n < 100000) {
			struct stat st;
			unsigned char *f;
			JSValue o;
			if (!strcmp(e->d_name, ".") || !strcmp(e->d_name, "..")) continue;
			f = stracpy(p);
			add_to_strn(&f, cast_uchar "/");
			add_to_strn(&f, cast_uchar e->d_name);
			if (!lstat(cast_const_char f, &st) && (S_ISREG(st.st_mode) || S_ISDIR(st.st_mode))) {
				o = JS_NewObject(c);
				JS_SetPropertyStr(c, o, "name", JS_NewString(c, e->d_name));
				JS_SetPropertyStr(c, o, "dir", JS_NewBool(c, S_ISDIR(st.st_mode)));
				JS_SetPropertyStr(c, o, "size", JS_NewInt64(c, st.st_size));
				JS_SetPropertyStr(c, o, "time", JS_NewInt64(c, (int64_t)st.st_mtime * 1000));
				JS_SetPropertyUint32(c, r, n++, o);
			}
			mem_free(f);
		}
		closedir(d);
	}
	mem_free(p);
	return r;
}

FN(n_rename)
{
	unsigned char *a = ARG_PATH(0), *b = ARG_PATH(1);
	struct stat st;
	int ok;
	make_dirs(b);
	ok = lstat(cast_const_char b, &st) && !rename(cast_const_char a, cast_const_char b);
	mem_free(a); mem_free(b);
	return JS_NewBool(c, ok);
}

FN(n_env)
{
	unsigned char *k = js_dup(c, argv[0]);
	const char *v = getenv(cast_const_char k);
	mem_free(k);
	return v ? JS_NewString(c, v) : JS_NULL;
}

FN(n_which)		/* a program's full path in the system's own style, or null */
{
	unsigned char *n = js_dup(c, argv[0]), *f = NULL;
	struct stat st;
	static const char *const ext[] = { "", ".exe", NULL };
	int i;
	JSValue r = JS_NULL;
	if (!*n) goto end;
	if (strpbrk(cast_const_char n, "/\\")) {
		f = native_path(stracpy(n));
		if (!stat(cast_const_char f, &st) && S_ISREG(st.st_mode)) goto ok;
		mem_free(f), f = NULL;
	} else {
		const char *path = getenv("PATH");
		while (path && *path) {
			size_t l = strcspn(path, ":");
			for (i = 0; l && ext[i]; i++) {
				f = memacpy(cast_uchar path, l);
				add_to_strn(&f, cast_uchar "/");
				add_to_strn(&f, n);
				add_to_strn(&f, cast_uchar ext[i]);
				if (!stat(cast_const_char f, &st) && S_ISREG(st.st_mode) && !access(cast_const_char f, X_OK)) goto ok;
				mem_free(f), f = NULL;
			}
			path += l;
			if (*path) path++;
		}
	}
	goto end;
	ok:
#ifdef __CYGWIN__
	{
		unsigned char *w = win_path(f);
		r = js_str(c, w);
		mem_free(w);
	}
#else
	r = js_str(c, f);
#endif
	mem_free(f);
	end:
	mem_free(n);
	return r;
}

/* ---- programs ---- */

static char **get_argv(JSContext *c, JSValueConst v)
{
	char **a;
	int64_t n = 0;
	int i;
	JSValue l = JS_GetPropertyStr(c, v, "length");
	JS_ToInt64(c, &n, l);
	JS_FreeValue(c, l);
	if (n < 1 || n > 200) return NULL;
	a = mem_calloc((size_t)(n + 1) * sizeof(char *));
	for (i = 0; i < n; i++) {
		JSValue e = JS_GetPropertyUint32(c, v, i);
		a[i] = cast_char js_dup(c, e);
		JS_FreeValue(c, e);
	}
	a[0] = cast_char native_path(cast_uchar a[0]);
#ifdef __CYGWIN__
	{
		unsigned char *w = win_path(cast_uchar a[0]);
		mem_free(a[0]);
		a[0] = cast_char w;
	}
#endif
	return a;
}

static void free_argv(char **a)
{
	int i;
	for (i = 0; a[i]; i++) mem_free(a[i]);
	mem_free(a);
}

/* Starts a program. A detached one outlives Links and has no output.
   Windows has its own versions of these, in os_dep.c. */
#ifdef __CYGWIN__
typedef void *program;
#define NO_PROGRAM	NULL
static program start_program(char **a, int out, int err, int detach) { return win_start_program(a, out, err, detach); }
static int end_program(program p, int stop, int code) { return win_end_program(p, stop); }
#else
typedef pid_t program;
#define NO_PROGRAM	-1
static program start_program(char **a, int out, int err, int detach)
{
	int i, st = 1, w;
	static const int sigs[] = { SIGCHLD, SIGPIPE, SIGINT, SIGTERM, SIGHUP };
	sigset_t none;
	pid_t pid = fork();
	if (!pid) {
		int n = open("/dev/null", O_RDWR);
		dup2(n, 0); dup2(out < 0 ? n : out, 1); dup2(err < 0 ? n : err, 2);
		for (i = 0; i < (int)(sizeof sigs / sizeof *sigs); i++) signal(sigs[i], SIG_DFL);
		sigemptyset(&none);
		sigprocmask(SIG_SETMASK, &none, NULL);
		for (i = 3; i < 1024; i++) close(i);
		if (detach) {
			setsid();
			if (fork()) _exit(0);
		}
		execvp(a[0], a);
		_exit(127);
	}
	if (pid > 0 && detach) {
		EINTRLOOP(w, waitpid(pid, &st, 0));
		if (w > 0 && st) return NO_PROGRAM;	/* w < 0: already collected by the main loop */
	}
	return pid;
}

/* returns the exit code, or the given code if the main loop has already collected it */
static int end_program(program p, int stop, int code)
{
	int st = 0, w;
	if (stop) kill(p, SIGKILL);
	EINTRLOOP(w, waitpid(p, &st, WNOHANG));
	return w <= 0 ? code : WIFEXITED(st) ? WEXITSTATUS(st) : 128;
}
#endif

struct lx_proc {			/* a program started by a plugin */
	list_entry_1st
	int id;
	program prog;
	int fd[2];
	unsigned char *out[2];
	int len[2];
	struct timer *timer;
	list_entry_last
};
static struct list_head lx_procs = { &lx_procs, &lx_procs };

static void proc_finish(struct lx_proc *p, int code)
{
	JSContext *c = plug.cx;
	JSValue o = JS_NewObject(c), a[3];
	int id = p->id, i;
	JS_SetPropertyStr(c, o, "code", JS_NewInt32(c, code));
	JS_SetPropertyStr(c, o, "stdout", JS_NewStringLen(c, cast_const_char p->out[0], p->len[0]));
	JS_SetPropertyStr(c, o, "stderr", JS_NewStringLen(c, cast_const_char p->out[1], p->len[1]));
	for (i = 0; i < 2; i++) {
		if (p->fd[i] >= 0) {
			set_handlers(p->fd[i], NULL, NULL, NULL);
			close(p->fd[i]);
		}
		mem_free(p->out[i]);
	}
	if (p->timer) kill_timer(p->timer);
	del_from_list(p);
	mem_free(p);
	a[0] = JS_NewString(c, "loaded");
	a[1] = JS_NewInt32(c, id);
	a[2] = o;
	JS_FreeValue(c, vm_call(&plug, 3, a));
}

static void proc_read(struct lx_proc *p, int i)
{
	unsigned char b[16384];
	ssize_t r;
	EINTRLOOP(r, read(p->fd[i], b, sizeof b));
	if (r > 0 && p->len[i] + r < 64 * 1024 * 1024) {
		add_bytes_to_str(&p->out[i], &p->len[i], b, (size_t)r);
		return;
	}
	if (r < 0 && (errno == EAGAIN)) return;
	set_handlers(p->fd[i], NULL, NULL, NULL);
	close(p->fd[i]);
	p->fd[i] = -1;
	if (p->fd[0] < 0 && p->fd[1] < 0) {
		proc_finish(p, end_program(p->prog, 0, p->len[0] ? 0 : 1));
	}
}
static void proc_read0(void *p) { proc_read(p, 0); }
static void proc_read1(void *p) { proc_read(p, 1); }

static void proc_timeout(void *p_)
{
	struct lx_proc *p = p_;
	p->timer = NULL;
	end_program(p->prog, 1, 0);
	add_to_str(&p->out[1], &p->len[1], cast_uchar "\nThe program took too long and was stopped.");
	proc_finish(p, 124);
}

FN(n_exec)		/* exec(id, argv, milliseconds) */
{
	struct lx_proc *p;
	int32_t id, ms;
	int i, po[2], pe[2];
	char **a = get_argv(c, argv[1]);
	program prog;
	JS_ToInt32(c, &id, argv[0]);
	JS_ToInt32(c, &ms, argv[2]);
	if (!a) return JS_ThrowTypeError(c, "exec needs a list of arguments");
	if (pipe(po)) {
		free_argv(a);
		return JS_ThrowPlainError(c, "pipe failed");
	}
	if (pipe(pe)) {
		close(po[0]); close(po[1]);
		free_argv(a);
		return JS_ThrowPlainError(c, "pipe failed");
	}
	for (i = 0; i < 2; i++) {
		fcntl(po[i], F_SETFD, FD_CLOEXEC);
		fcntl(pe[i], F_SETFD, FD_CLOEXEC);
	}
	prog = start_program(a, po[1], pe[1], 0);
	free_argv(a);
	close(po[1]); close(pe[1]);
	if (prog == NO_PROGRAM) {
		close(po[0]); close(pe[0]);
		return JS_ThrowPlainError(c, "could not start the program");
	}
	p = mem_calloc(sizeof(struct lx_proc));
	p->id = id;
	p->prog = prog;
	p->fd[0] = po[0]; p->fd[1] = pe[0];
	p->out[0] = init_str(); p->out[1] = init_str();
	set_nonblock(po[0]); set_nonblock(pe[0]);
	add_to_list(lx_procs, p);
	set_handlers(po[0], proc_read0, NULL, p);
	set_handlers(pe[0], proc_read1, NULL, p);
	p->timer = install_timer(ms, proc_timeout, p);
	return JS_UNDEFINED;
}

FN(n_spawn)		/* start a program that outlives Links */
{
	char **a = get_argv(c, argv[0]);
	program prog;
	if (!a) return JS_FALSE;
	prog = start_program(a, -1, -1, 1);
	free_argv(a);
	return JS_NewBool(c, prog != NO_PROGRAM);
}

/* ---- zip archives (EPUB) ---- */

static struct { unsigned char *path, *data; size_t len; time_t time; } zip;
#define U16(p) ((unsigned)(p)[0] | (unsigned)(p)[1] << 8)
#define U32(p) ((size_t)U16(p) | (size_t)U16((p) + 2) << 16)

static int zip_open(unsigned char *path)
{
	struct stat st;
	if (stat(cast_const_char path, &st)) return -1;
	if (zip.path && !strcmp(cast_const_char zip.path, cast_const_char path) && zip.time == st.st_mtime) return 0;
	if (zip.path) mem_free(zip.path), zip.path = NULL;
	if (zip.data) mem_free(zip.data), zip.data = NULL;
	if (!(zip.data = slurp(path, &zip.len, 512 * 1024 * 1024))) return -1;
	zip.path = stracpy(path);
	zip.time = st.st_mtime;
	return 0;
}

/* steps through the central directory; returns the entry at *pos and moves on */
static unsigned char *zip_next(size_t *pos, unsigned *left)
{
	unsigned char *e;
	size_t n;
	if (!*pos) {
		size_t i;
		if (zip.len < 22) return NULL;
		for (i = zip.len - 22; ; i--) {
			if (!memcmp(zip.data + i, "PK\5\6", 4)) break;
			if (!i || zip.len - i > 66000) return NULL;
		}
		*left = U16(zip.data + i + 10);
		*pos = U32(zip.data + i + 16);
		if (!*pos) return NULL;
	}
	if (!*left || *pos > zip.len || zip.len - *pos < 46) return NULL;
	e = zip.data + *pos;
	if (memcmp(e, "PK\1\2", 4)) return NULL;
	n = 46 + (size_t)U16(e + 28) + U16(e + 30) + U16(e + 32);
	if (zip.len - *pos < n) return NULL;
	*pos += n;
	--*left;
	return e;
}

FN(n_zip_list)
{
	unsigned char *p = ARG_PATH(0), *e;
	JSValue r = JS_NULL;
	size_t pos = 0;
	unsigned left;
	uint32_t n = 0;
	if (!zip_open(p)) while ((e = zip_next(&pos, &left))) {
		if (JS_IsNull(r)) r = JS_NewArray(c);
		JS_SetPropertyUint32(c, r, n++, JS_NewStringLen(c, cast_const_char(e + 46), U16(e + 28)));
	}
	mem_free(p);
	return r;
}

FN(n_zip_read)		/* zipRead(path, name) -> ArrayBuffer or null */
{
	unsigned char *p = ARG_PATH(0), *name = js_dup(c, argv[1]), *e;
	size_t nl = strlen(cast_const_char name), pos = 0;
	unsigned left;
	JSValue r = JS_NULL;
	if (!zip_open(p)) while ((e = zip_next(&pos, &left))) {
		size_t cs, us, off, start;
		unsigned method;
		if (U16(e + 28) != nl || memcmp(e + 46, name, nl)) continue;
		method = U16(e + 10);
		cs = U32(e + 20); us = U32(e + 24); off = U32(e + 42);
		if (us > 128 * 1024 * 1024 || off > zip.len || zip.len - off < 30 || memcmp(zip.data + off, "PK\3\4", 4)) break;
		start = off + 30 + U16(zip.data + off + 26) + U16(zip.data + off + 28);
		if (start > zip.len || zip.len - start < cs || (U16(e + 8) & 1)) break;
		if (!method && cs == us) r = JS_NewArrayBufferCopy(c, zip.data + start, us);
		else if (method == 8) {
			z_stream z;
			unsigned char *out = mem_alloc(us + 1);
			memset(&z, 0, sizeof z);
			z.next_in = zip.data + start; z.avail_in = (uInt)cs;
			z.next_out = out; z.avail_out = (uInt)us + 1;
			if (inflateInit2(&z, -MAX_WBITS) == Z_OK) {
				if (inflate(&z, Z_FINISH) == Z_STREAM_END && z.total_out == us) r = JS_NewArrayBufferCopy(c, out, us);
				inflateEnd(&z);
			}
			mem_free(out);
		}
		break;
	}
	mem_free(p); mem_free(name);
	return r;
}

/* ---- the browser itself ---- */

FN(n_message)
{
	unsigned char *t = js_dup(c, argv[0]), *m = js_dup(c, argv[1]);
	show_message(cur_ses(), t, m);
	mem_free(t); mem_free(m);
	return JS_UNDEFINED;
}

static unsigned char *open_url;
static void open_later(void *xxx)
{
	struct session *ses = cur_ses();
	unsigned char *u = open_url;
	open_url = NULL;
	if (u && ses) goto_url_utf8(ses, u);
	if (u) mem_free(u);
}

FN(n_open)
{
	if (open_url) mem_free(open_url);
	else install_timer(0, open_later, NULL);
	open_url = js_dup(c, argv[0]);
	return JS_UNDEFINED;
}

static void lx_apply_plugins(struct lx_page *p);

static void refresh_frames(struct f_data_c *fd)
{
	struct f_data_c *f;
	struct list_head *lf;
	if (fd->lx) lx_apply_plugins(fd->lx);
	foreach(struct f_data_c, f, lf, fd->subframes) refresh_frames(f);
}

static void refresh_later(void *how)
{
	struct session *ses = cur_ses();
	if (!ses) return;
	if (how) {
		reload(ses, NC_CACHE);
		return;
	}
	refresh_frames(ses->screen);
	html_interpret_recursive(ses->screen);
	draw_formatted(ses);
}

FN(n_current)		/* the HTML now on the screen */
{
	struct session *ses = cur_ses();
	struct f_data_c *fd = ses ? current_frame(ses) : NULL;
	struct lx_page *p = fd ? fd->lx : NULL;
	return p ? js_str(c, p->html ? p->html : p->raw) : JS_NULL;
}

FN(n_refresh)	{ install_timer(0, refresh_later, NULL); return JS_UNDEFINED; }
FN(n_reload)	{ install_timer(0, refresh_later, DUMMY); return JS_UNDEFINED; }

FN(n_width)
{
	int32_t w;
	JS_ToInt32(c, &w, argv[0]);
	lx_width = w < 0 ? 0 : w;
	if (cur_ses()) install_timer(0, refresh_later, NULL);
	return JS_UNDEFINED;
}

static void bars_later(void *xxx)
{
	struct session *ses;
	struct list_head *l;
	foreach(struct session, ses, l, sessions) lx_resize(ses);
}

FN(n_bars)
{
	int b = JS_ToBool(c, argv[0]);
	if (b != lx_bars) {
		lx_bars = b;
		install_timer(0, bars_later, NULL);
	}
	return JS_UNDEFINED;
}

/* ---- plugin:// ---- */

FN(n_reply)		/* reply(id, status, redirect, type, data) */
{
	struct connection *cn;
	struct list_head *l;
	double id;
	int32_t status;
	JS_ToFloat64(c, &id, argv[0]);
	JS_ToInt32(c, &status, argv[1]);
	foreach(struct connection, cn, l, queue) if ((double)cn->count == id && is_plugin_url(cn->url)) {
		struct cache_entry *e;
		size_t n = 0;
		const char *s = NULL;
		uint8_t *b;
		unsigned char *type = js_dup(c, argv[3]), *to = js_dup(c, argv[2]);
		int r = 0;
		if (!cn->cache) {
			if (get_connection_cache_entry(cn)) {
				mem_free(type); mem_free(to);
				setcstate(cn, S_OUT_OF_MEM);
				abort_connection(cn);
				return JS_UNDEFINED;
			}
			cn->cache->refcount--;
		}
		e = cn->cache;
		if (e->head) mem_free(e->head);
		e->head = stracpy(cast_uchar "\r\nContent-Type: ");
		add_to_strn(&e->head, type);
		add_to_strn(&e->head, cast_uchar "\r\n");
		e->http_code = status;
		e->expire_time = casecmp(type, cast_uchar "image/", 6) ? 1 : 0;	/* ask again next time */
		if (e->redirect) mem_free(e->redirect), e->redirect = NULL;
		if (*to) e->redirect = stracpy(to);
		if (JS_IsString(argv[4])) b = (uint8_t *)(s = JS_ToCStringLen(c, &n, argv[4]));
		else b = JS_GetArrayBuffer(c, &n, argv[4]);
		if (b && n) r = add_fragment(e, 0, b, (off_t)n);
		if (r >= 0) {
			truncate_entry(e, (off_t)n, 1);
			e->incomplete = 0;
		}
		if (s) JS_FreeCString(c, s);
		mem_free(type); mem_free(to);
		setcstate(cn, r < 0 ? r : S__OK);
		abort_connection(cn);
		break;
	}
	if (JS_HasException(c)) JS_FreeValue(c, JS_GetException(c));
	return JS_UNDEFINED;
}

struct plugin_call { tcount count; };

static void plugin_start(void *pc_)
{
	struct plugin_call *pc = pc_;
	struct connection *cn;
	struct list_head *l;
	foreach(struct connection, cn, l, queue) if (cn->count == pc->count) {
		JSValue a[5];
		unsigned char *url = stracpy(cn->url), *post = cast_uchar strchr(cast_const_char url, POST_CHAR), *body = NULL;
		int n = 3;
		if (post) {		/* decode the hex form of a posted body */
			unsigned char *h = cast_uchar strchr(cast_const_char post, '\n');
			size_t i, len;
			*post = 0;
			if (h) {
				h++;
				len = strlen(cast_const_char h) / 2;
				body = mem_alloc(len + 1);
				for (i = 0; i < len; i++) {
					unsigned v = 0;
					sscanf(cast_const_char(h + 2 * i), "%2x", &v);
					body[i] = (unsigned char)v;
				}
				body[len] = 0;
			}
		}
		a[0] = JS_NewString(plug.cx, "handle");
		a[1] = JS_NewFloat64(plug.cx, (double)cn->count);
		a[2] = js_str(plug.cx, url);
		if (body) a[n++] = js_str(plug.cx, body);
		mem_free(url);
		if (body) mem_free(body);
		mem_free(pc);
		{
		tcount count = cn->count;	/* the reply can end this connection */
		JS_FreeValue(plug.cx, vm_call(&plug, n, a));
		if (plug.failed) {
			a[0] = JS_NewString(plug.cx, "failed");
			a[1] = JS_NewFloat64(plug.cx, (double)count);
			JS_FreeValue(plug.cx, vm_call(&plug, 2, a));
		}
		}
		return;
	}
	mem_free(pc);
}

void lx_plugin_func(struct connection *c)
{
	struct plugin_call *pc;
	if (!plug.cx) {
		setcstate(c, S_BAD_URL);
		abort_connection(c);
		return;
	}
	pc = mem_alloc(sizeof(struct plugin_call));
	pc->count = c->count;
	setcstate(c, S_TRANS);
	install_timer(0, plugin_start, pc);
}

/* ------------------------------------------------------------- virtual machines */

static const JSCFunctionListEntry shared_fns[] = {
	JS_CFUNC_DEF("log", 1, n_log), JS_CFUNC_DEF("resolve", 2, n_resolve), JS_CFUNC_DEF("utf8", 1, n_utf8),
	JS_CFUNC_DEF("run", 2, n_run), JS_CFUNC_DEF("func", 1, n_func), JS_CFUNC_DEF("random", 1, n_random),
	JS_CFUNC_DEF("request", 5, n_request),
};
static const JSCFunctionListEntry page_fns[] = {
	JS_CFUNC_DEF("navigate", 3, n_navigate), JS_CFUNC_DEF("cookies", 2, n_cookies), JS_CFUNC_DEF("storage", 2, n_storage),
	JS_CFUNC_DEF("message", 1, n_alert), JS_CFUNC_DEF("allowScript", 1, n_allow_script),
};
static const JSCFunctionListEntry plugin_fns[] = {
	JS_CFUNC_DEF("path", 1, n_path), JS_CFUNC_DEF("showPath", 1, n_show_path), JS_CFUNC_DEF("readBytes", 1, n_read_bytes), JS_CFUNC_DEF("current", 0, n_current), JS_CFUNC_DEF("readFile", 1, n_read_file), JS_CFUNC_DEF("writeFile", 2, n_write_file),
	JS_CFUNC_DEF("readDir", 1, n_read_dir), JS_CFUNC_DEF("rename", 2, n_rename), JS_CFUNC_DEF("env", 1, n_env),
	JS_CFUNC_DEF("which", 1, n_which), JS_CFUNC_DEF("exec", 3, n_exec), JS_CFUNC_DEF("spawn", 1, n_spawn),
	JS_CFUNC_DEF("zipList", 1, n_zip_list), JS_CFUNC_DEF("zipRead", 2, n_zip_read), JS_CFUNC_DEF("message", 2, n_message),
	JS_CFUNC_DEF("open", 1, n_open), JS_CFUNC_DEF("refresh", 0, n_refresh), JS_CFUNC_DEF("reload", 0, n_reload),
	JS_CFUNC_DEF("width", 1, n_width), JS_CFUNC_DEF("bars", 1, n_bars), JS_CFUNC_DEF("reply", 5, n_reply),
};
#define COUNT(a) ((int)(sizeof(a) / sizeof(*(a))))

static int vm_open(struct lx_vm *vm, struct lx_page *page, unsigned char *referrer)
{
	JSValue g, n, r;
	const unsigned char *code = page ? lxrt_page : lxrt_plug;
	size_t len = page ? sizeof lxrt_page - 1 : sizeof lxrt_plug - 1;
	memset(vm, 0, sizeof *vm);
	vm->page = page;
	if (!(vm->rt = JS_NewRuntime())) return -1;
	JS_SetMemoryLimit(vm->rt, page ? PAGE_MEMORY : PLUGIN_MEMORY);
	JS_SetMaxStackSize(vm->rt, 1024 * 1024);
	JS_SetInterruptHandler(vm->rt, on_interrupt, vm);
	if (!(vm->cx = JS_NewContext(vm->rt))) {
		JS_FreeRuntime(vm->rt);
		vm->rt = NULL;
		return -1;
	}
	JS_SetContextOpaque(vm->cx, vm);
	n = JS_NewObject(vm->cx);
	JS_SetPropertyFunctionList(vm->cx, n, shared_fns, COUNT(shared_fns));
	if (page) JS_SetPropertyFunctionList(vm->cx, n, page_fns, COUNT(page_fns));
	else JS_SetPropertyFunctionList(vm->cx, n, plugin_fns, COUNT(plugin_fns));
	JS_SetPropertyStr(vm->cx, n, "agent", JS_NewString(vm->cx, "Links (2.30; Links Focus)"));
	JS_SetPropertyStr(vm->cx, n, "referrer", js_str(vm->cx, referrer));
	JS_SetPropertyStr(vm->cx, n, "version", JS_NewString(vm->cx, LX_VERSION));
#ifdef __CYGWIN__
	JS_SetPropertyStr(vm->cx, n, "platform", JS_NewString(vm->cx, "windows"));
#else
	JS_SetPropertyStr(vm->cx, n, "platform", JS_NewString(vm->cx, "unix"));
#endif
	if (!page) {
		JS_SetPropertyStr(vm->cx, n, "home", js_str(vm->cx, links_home));
		JS_SetPropertyStr(vm->cx, n, "pluginDir", js_str(vm->cx, plugin_dir));
	}
	g = JS_GetGlobalObject(vm->cx);
	JS_SetPropertyStr(vm->cx, g, "__lx", n);
	JS_FreeValue(vm->cx, g);
	vm->entry = JS_UNDEFINED;
	vm_enter(vm);
	r = JS_Eval(vm->cx, cast_const_char code, len, page ? "page.js" : "plug.js", JS_EVAL_TYPE_GLOBAL);
	vm_leave(vm);
	if (JS_IsFunction(vm->cx, r)) {
		vm->entry = r;
		return 0;
	}
	log_exception(vm);
	JS_FreeValue(vm->cx, r);
	JS_FreeContext(vm->cx);
	JS_FreeRuntime(vm->rt);
	vm->cx = NULL;
	vm->rt = NULL;
	return -1;
}

static void vm_close(struct lx_vm *vm)
{
	struct lx_req *r;
	struct list_head *l;
	if (!vm->cx) return;
	foreach(struct lx_req, r, l, lx_reqs) if (r->vm == vm) {
		l = l->prev;
		req_free(r);
	}
	JS_FreeValue(vm->cx, vm->entry);
	JS_FreeContext(vm->cx);
	JS_FreeRuntime(vm->rt);
	vm->cx = NULL;
	vm->rt = NULL;
}

/* ----------------------------------------------------------------------- pages */

/* what the user has typed or ticked: [[lxid, kind, text, state], ...] */
static JSValue form_values(struct lx_page *p)
{
	JSContext *c = p->vm.cx;
	JSValue list = JS_NewArray(c), e;
	struct form_control *fc;
	struct list_head *l;
	uint32_t n = 0;
	struct f_data_c *fd = p->fd;
	if (!fd->f_data || !fd->vs || fd->f_data->rq != fd->f_data->rq) return list;
	foreach(struct form_control, fc, l, fd->f_data->forms) {
		struct form_state *fs;
		const char *kind;
		unsigned char *s;
		if (!fc->lxid) continue;
		if (fc->type == FC_CHECKBOX || fc->type == FC_RADIO) kind = "check";
		else if (fc->type == FC_SELECT) kind = "select";
		else if (fc->type == FC_TEXT || fc->type == FC_PASSWORD || fc->type == FC_TEXTAREA) kind = "text";
		else continue;
		if (!(fs = find_form_state(fd, fc))) continue;
		e = JS_NewArray(c);
		s = convert(term_charset(fd->ses->term), utf8_table, fs->string ? fs->string : cast_uchar "", NULL);
		JS_SetPropertyUint32(c, e, 0, JS_NewInt32(c, fc->lxid));
		JS_SetPropertyUint32(c, e, 1, JS_NewString(c, kind));
		JS_SetPropertyUint32(c, e, 2, js_str(c, s));
		JS_SetPropertyUint32(c, e, 3, JS_NewInt32(c, fs->state));
		JS_SetPropertyUint32(c, list, n++, e);
		mem_free(s);
	}
	return list;
}

static JSValue page_call(struct lx_page *p, const char *op, int forms, JSValue arg, JSValue arg2)
{
	JSValue a[4];
	int n = 2;
	a[0] = JS_NewString(p->vm.cx, op);
	a[1] = forms ? form_values(p) : JS_NULL;
	if (!JS_IsUndefined(arg)) a[n++] = arg;
	if (!JS_IsUndefined(arg2)) a[n++] = arg2;
	return vm_call(&p->vm, n, a);
}

static void page_timer(void *p_)
{
	struct lx_page *p = p_;
	p->timer = NULL;
	JS_FreeValue(p->vm.cx, page_call(p, "timer", 1, JS_UNDEFINED, JS_UNDEFINED));
	lx_after(p);
}

static void page_skip(void *p_)
{
	struct lx_page *p = p_;
	p->skip_timer = NULL;
	JS_FreeValue(p->vm.cx, page_call(p, "skip", 1, JS_UNDEFINED, JS_UNDEFINED));
	lx_after(p);
}

static int auto_navs;
static uttime auto_nav_time;

static void page_navigate(void *p_)
{
	struct lx_page *p = p_;
	struct f_data_c *fd = p->fd;
	struct session *ses = fd->ses;
	unsigned char *u = p->nav_url;
	int mode = p->nav_mode, gesture = p->gesture;
	p->nav_timer = NULL;
	p->nav_url = NULL;
	if (!gesture) {			/* scripts may redirect, but not trap the user */
		if (get_time() - auto_nav_time > 30000) auto_navs = 0;
		auto_nav_time = get_time();
		if (p->from_back || mode > 1 || ++auto_navs > MAX_AUTO_NAV) {
			mem_free(u);
			return;
		}
	} else auto_navs = 0;
	if (mode == 2) reload(ses, NC_RELOAD);
	else if (mode == 3) go_back(ses, 1);
	else if (mode == 4) go_back(ses, -1);
	else {
		if (mode == 5) {
			unsigned char *b = p->nav_body ? p->nav_body : cast_uchar "", h[3];
			int l = (int)strlen(cast_const_char u), i;
			add_chr_to_str(&u, &l, POST_CHAR);
			add_to_str(&u, &l, cast_uchar "application/x-www-form-urlencoded\n");
			for (i = 0; b[i]; i++) {
				sprintf(cast_char h, "%02x", b[i]);
				add_bytes_to_str(&u, &l, h, 2);
			}
		}
		goto_url_f(ses, NULL, u, cast_uchar "_self", fd, -1, 0, 0, 0);
	}
	mem_free(u);
	/* p may be gone now */
}

/* after any script ran: arrange timers, navigation and redrawing */
static void lx_after(struct lx_page *p)
{
	JSValue s, v;
	int32_t next = -1, pending = 0, queued = 0;
	JSContext *c = p->vm.cx;
	uttime now = get_time();
	if (p->nav_url && !p->nav_timer) p->nav_timer = install_timer(0, page_navigate, p);
	s = page_call(p, "state", 0, JS_UNDEFINED, JS_UNDEFINED);
	if (!JS_IsObject(s)) return;
	v = JS_GetPropertyUint32(c, s, 0); JS_ToInt32(c, &next, v); JS_FreeValue(c, v);
	v = JS_GetPropertyUint32(c, s, 1); JS_ToInt32(c, &pending, v); JS_FreeValue(c, v);
	v = JS_GetPropertyUint32(c, s, 2); JS_ToInt32(c, &queued, v); JS_FreeValue(c, v);
	JS_FreeValue(c, s);
	if (p->timer) kill_timer(p->timer), p->timer = NULL;
	if (next >= 0 && (now - p->user_time < LIVE_MS || pending)) p->timer = install_timer(next < 10 ? 10 : next, page_timer, p);
	if (queued && !p->skip_timer && now - p->started < SCRIPT_WAIT_MS) p->skip_timer = install_timer(SCRIPT_WAIT_MS, page_skip, p);
	if (!p->render_timer) {
		uttime wait = 40;
		if (p->last_render && now - p->last_render < 400) wait = 400 - (now - p->last_render);
		if (queued && now - p->started < 3000) wait = 3000 - (now - p->started);
		p->render_timer = install_timer(wait, lx_render, p);
	} else if (!queued && now - p->started < 3000) {	/* scripts arrived early */
		kill_timer(p->render_timer);
		p->render_timer = install_timer(40, lx_render, p);
	}
}

static int take_raw(struct lx_page *p)		/* fetch the page as the scripts left it; 1 if it changed */
{
	JSValue v = page_call(p, "render", p->raw != NULL, JS_UNDEFINED, JS_UNDEFINED);
	unsigned char *s;
	if (!JS_IsString(v)) {
		JS_FreeValue(p->vm.cx, v);
		return 0;
	}
	s = js_dup(p->vm.cx, v);
	JS_FreeValue(p->vm.cx, v);
	if (p->raw && !strcmp(cast_const_char p->raw, cast_const_char s)) {
		mem_free(s);
		return 0;
	}
	if (p->raw) mem_free(p->raw);
	p->raw = s;
	return 1;
}

static void lx_apply_plugins(struct lx_page *p)
{
	JSValue a[3], v;
	if (p->html) mem_free(p->html), p->html = NULL;
	if (plug.cx) {
		a[0] = JS_NewString(plug.cx, "page");
		a[1] = js_str(plug.cx, p->url);
		a[2] = js_str(plug.cx, p->raw);
		v = vm_call(&plug, 3, a);
		if (JS_IsString(v)) {
			p->html = js_dup(plug.cx, v);
			if (!*p->html) mem_free(p->html), p->html = NULL;
		}
		JS_FreeValue(plug.cx, v);
	}
	if (!p->html && p->vm.cx) p->html = stracpy(p->raw);
}

static void lx_render(void *p_)
{
	struct lx_page *p = p_;
	p->render_timer = NULL;
#ifdef G
	if (p->fd->ses->locked_link) {		/* never disturb someone who is typing */
		p->render_timer = install_timer(500, lx_render, p);
		return;
	}
#endif
	if (!take_raw(p)) return;
	lx_apply_plugins(p);
	p->last_render = get_time();
	lx_redraw(p->fd);
}

static void lx_redraw(struct f_data_c *fd)
{
	html_interpret_recursive(fd);
	draw_formatted(fd->ses);
}

static int is_html(struct f_data_c *fd)
{
	struct cache_entry *ce = fd->rq->ce;
	unsigned char *ct;
	int r;
	if (fd->vs && fd->vs->plain > 0) return 0;
	if (!(ct = parse_http_header(ce->head, cast_uchar "Content-Type", NULL))) return fd->vs && !fd->vs->plain;
	r = !casecmp(ct, cast_uchar "text/html", 9) || !casecmp(ct, cast_uchar "application/xhtml", 17);
	mem_free(ct);
	return r;
}

int lx_hold(struct f_data_c *fd)
{
	return fd->ses && fd->rq && fd->rq->ce && fd->rq->state >= 0 && !fd->f_data && plug.cx && (is_web_url(fd->rq->url) || is_plugin_url(fd->rq->url)) && is_html(fd);
}

static int is_utf8(const unsigned char *s, size_t len)
{
	size_t i = 0;
	while (i < len) {
		int n = s[i] < 0x80 ? 0 : s[i] >= 0xc2 && s[i] < 0xe0 ? 1 : s[i] >= 0xe0 && s[i] < 0xf0 ? 2 : s[i] >= 0xf0 && s[i] < 0xf5 ? 3 : -1;
		if (n < 0) return 0;
		for (i++; n && i < len; n--, i++) if ((s[i] & 0xc0) != 0x80) return 0;
	}
	return 1;
}

static void lx_start(struct f_data_c *fd, unsigned char *start, size_t len)
{
	struct lx_page *p;
	struct cache_entry *ce = fd->rq->ce;
	unsigned char *head, *t, *text;
	int hdl = 0, pre, ass, js;
	struct conv_table *ct;
	(void)ct;
	p = mem_calloc(sizeof(struct lx_page));
	p->fd = fd;
	fd->lx = p;
	p->url = stracpy(fd->rq->url);
	if ((t = cast_uchar strchr(cast_const_char p->url, POST_CHAR))) *t = 0;
	p->from_back = lx_back;
	p->started = p->user_time = get_time();

	head = init_str();
	if (ce->head) add_to_str(&head, &hdl, ce->head);
	scan_http_equiv(start, start + len, &head, &hdl, &t, NULL, NULL, &pre, NULL);
	ct = get_convert_table(head, utf8_table, fd->ses->ds.assume_cp, &p->cp, &ass, fd->ses->ds.hard_assume);
	mem_free(head); mem_free(t);
	if (ass && is_utf8(start, len)) p->cp = utf8_table;	/* most pages that don't say are UTF-8 */
	text = memacpy(start, len);
	for (hdl = 0; (size_t)hdl < len; hdl++) if (!text[hdl]) text[hdl] = ' ';
	if (p->cp != utf8_table) {
		t = convert(p->cp, utf8_table, text, NULL);
		mem_free(text);
		text = t;
	}

	js = is_web_url(p->url) && (strcasestr(cast_const_char text, "<script") || strcasestr(cast_const_char text, " onclick=")) && plugins_allow_script(p->url, p->url);
	if (js && !vm_open(&p->vm, p, fd->loc ? fd->loc->prev_url : NULL)) {
		JSContext *c = p->vm.cx;
		JS_FreeValue(c, page_call(p, "init", 0, js_str(c, p->url), js_str(c, text)));
		if (!take_raw(p)) {		/* the scripts failed badly; show the page as it came */
			vm_close(&p->vm);
			p->raw = text;
			text = NULL;
		}
	} else {
		p->raw = text;
		text = NULL;
	}
	if (text) mem_free(text);
	lx_apply_plugins(p);
	p->last_render = get_time();
	if (p->vm.cx) lx_after(p);
}

int jsint_get_source(struct f_data_c *fd, unsigned char **start, size_t *len)
{
	if (!start) return fd->lx && fd->lx->html;
	if (!fd->ses || !fd->rq || !fd->rq->ce || !plug.cx || (fd->vs && fd->vs->plain > 0)) return 0;
	if (!fd->lx && fd->rq->state < 0 && *start && *len && *len < MAX_PAGE && is_web_url(fd->rq->url) && is_html(fd)) lx_start(fd, *start, *len);
	if (!fd->lx || !fd->lx->html) return 0;
	*start = fd->lx->html;
	*len = strlen(cast_const_char fd->lx->html);
	return 1;
}

static void leave_plugin_page(struct f_data_c *fd)
{
	JSValue a[3];
	if (!plug.cx || !fd->rq || !is_plugin_url(fd->rq->url) || !fd->f_data || !fd->vs || !fd->done) return;
	a[0] = JS_NewString(plug.cx, "leave");
	a[1] = js_str(plug.cx, fd->rq->url);
	a[2] = JS_NewFloat64(plug.cx, fd->f_data->y > 0 ? (double)fd->vs->view_pos / fd->f_data->y : 0);
	JS_FreeValue(plug.cx, vm_call(&plug, 3, a));
}

void jsint_destroy(struct f_data_c *fd)
{
	struct lx_page *p = fd->lx;
	leave_plugin_page(fd);
	if (!p) return;
	fd->lx = NULL;
	vm_close(&p->vm);
	if (p->timer) kill_timer(p->timer);
	if (p->render_timer) kill_timer(p->render_timer);
	if (p->nav_timer) kill_timer(p->nav_timer);
	if (p->skip_timer) kill_timer(p->skip_timer);
	mem_free(p->url);
	if (p->raw) mem_free(p->raw);
	if (p->html) mem_free(p->html);
	if (p->nav_url) mem_free(p->nav_url);
	if (p->nav_body) mem_free(p->nav_body);
	mem_free(p);
}

void jsint_execute_code(struct f_data_c *fd, unsigned char *code, int len, int write_pos, int onclick_submit, int onsubmit, struct links_event *ev) { }
void jsint_scan_script_tags(struct f_data_c *fd) { }

void lx_page_done(struct f_data_c *fd)	/* reopen a plugin page where the reader left it */
{
	JSValue a[2], v;
	double pos = 0;
	if (!plug.cx || !fd->rq || !is_plugin_url(fd->rq->url) || !fd->f_data || !fd->vs || fd->vs->view_pos || fd->goto_position || fd->went_to_position) return;
	a[0] = JS_NewString(plug.cx, "position");
	a[1] = js_str(plug.cx, fd->rq->url);
	v = vm_call(&plug, 2, a);
	JS_ToFloat64(plug.cx, &pos, v);
	JS_FreeValue(plug.cx, v);
	if (pos > 0 && pos <= 1) {
		fd->vs->view_pos = (int)(pos * fd->f_data->y);
		draw_fd(fd);
	}
}

unsigned char *lx_head(struct f_data *f, unsigned char *head)	/* rewritten pages are always UTF-8 */
{
	unsigned char *h;
	if (!f->fd || !f->fd->lx || !f->fd->lx->html) return stracpy(head);
	h = stracpy(cast_uchar "\r\nContent-Type: text/html; charset=utf-8\r\n");
	if (head) add_to_strn(&h, head);
	return h;
}

int lx_form_cp(struct f_data_c *fd, int cp)
{
	return fd->lx && fd->lx->html ? fd->lx->cp : cp;
}

/* ---------------------------------------------------------------- user actions */

static struct lx_page *live(struct f_data_c *fd)
{
	return fd && fd->lx && fd->lx->vm.cx && !fd->lx->vm.depth ? fd->lx : NULL;
}

static int act(struct lx_page *p, const char *op, int lxid)
{
	JSValue v;
	int r;
	p->user_time = get_time();
	p->gesture = 1;
	v = page_call(p, op, 1, lxid ? JS_NewInt32(p->vm.cx, lxid) : JS_UNDEFINED, JS_UNDEFINED);
	r = JS_ToBool(p->vm.cx, v);
	JS_FreeValue(p->vm.cx, v);
	p->last_render = 0;		/* answer the user at once */
	lx_after(p);
	return r;
}

int lx_click(struct f_data_c *fd, struct link *link)
{
	struct lx_page *p = live(fd);
	int id = link->form ? link->form->lxid : link->js_event ? link->js_event->lxid : 0;
	return p && id ? act(p, "click", id) : 0;
}

int lx_submit(struct f_data_c *fd, struct form_control *form)
{
	struct lx_page *p = live(fd);
	return p && form->lxid ? act(p, "submit", form->lxid) : 0;
}

void lx_touch(struct f_data_c *fd)
{
	struct lx_page *p = live(fd);
	if (p) act(p, "timer", 0);
}

static unsigned char *ses_url(struct session *ses)
{
	struct f_data_c *fd = current_frame(ses);
	return fd && fd->rq ? fd->rq->url : NULL;
}

int lx_key(struct session *ses, struct links_event *ev)
{
	unsigned char k[4];
	JSValue a[4], v;
	int r;
	struct f_data_c *fd;
	lx_ses = ses;
	if (!plug.cx || ev->y & (KBD_CTRL | KBD_ALT)) return 0;
	if (ev->x <= KBD_F1 && ev->x >= KBD_F12) sprintf(cast_char k, "F%d", (int)(KBD_F1 - ev->x + 1));
	else if (ev->x > ' ' && ev->x < 127) k[0] = (unsigned char)ev->x, k[1] = 0;
	else return 0;
	fd = current_frame(ses);
	a[0] = JS_NewString(plug.cx, "key");
	a[1] = js_str(plug.cx, k);
	a[2] = js_str(plug.cx, ses_url(ses));
	a[3] = js_str(plug.cx, fd && fd->f_data ? fd->f_data->title : NULL);
	v = vm_call(&plug, 4, a);
	r = JS_ToBool(plug.cx, v);
	JS_FreeValue(plug.cx, v);
	return r;
}

int lx_save(struct session *ses)
{
	struct f_data_c *fd = current_frame(ses);
	struct form_control *form;
	unsigned char *u;
	if (!fd || !fd->rq || !is_plugin_url(fd->rq->url) || !fd->vs || !fd->f_data) return 0;
	if (fd->vs->current_link < 0 || fd->vs->current_link >= fd->f_data->nlinks) return 0;
	if (!(form = fd->f_data->links[fd->vs->current_link].form) || form->type == FC_RESET) return 0;
	if (!(u = get_form_url(ses, fd, form, NULL))) return 0;
#ifdef G
	ses->locked_link = 0;
#endif
	goto_url_f(ses, NULL, u, NULL, fd, -1, 0, 0, 0);
	mem_free(u);
	return 1;
}

/* the Plugins menu */
static void menu_command(struct terminal *term, void *n_, void *ses_)
{
	struct session *ses = ses_;
	JSValue a[4], v;
	lx_ses = ses;
	a[0] = JS_NewString(plug.cx, "menuRun");
	a[1] = JS_NewInt32(plug.cx, (int)(my_intptr_t)n_);
	a[2] = js_str(plug.cx, ses_url(ses));
	a[3] = js_str(plug.cx, NULL);
	v = vm_call(&plug, 4, a);
	JS_FreeValue(plug.cx, v);
}

void lx_menu(struct terminal *term, void *xxx, void *ses_)
{
	struct session *ses = ses_;
	JSValue a[2], v, l;
	JSContext *c = plug.cx;
	struct menu_item *mi;
	int32_t n = 0, i;
	if (!c) return;
	a[0] = JS_NewString(c, "menu");
	a[1] = js_str(c, ses_url(ses));
	v = vm_call(&plug, 2, a);
	l = JS_GetPropertyStr(c, v, "length");
	JS_ToInt32(c, &n, l);
	JS_FreeValue(c, l);
	if (n < 1 || n > 100) {
		JS_FreeValue(c, v);
		return;
	}
	mi = mem_calloc((size_t)(n + 1) * sizeof(struct menu_item));
	for (i = 0; i < n; i++) {
		JSValue e = JS_GetPropertyUint32(c, v, i), x;
		x = JS_GetPropertyUint32(c, e, 0);
		mi[i].text = js_dup(c, x);
		JS_FreeValue(c, x);
		x = JS_GetPropertyUint32(c, e, 1);
		mi[i].rtext = js_dup(c, x);
		JS_FreeValue(c, x);
		JS_FreeValue(c, e);
		mi[i].hotkey = cast_uchar "";
		mi[i].func = menu_command;
		mi[i].data = (void *)(my_intptr_t)i;
		mi[i].free_i = MENU_FREE_ITEMS | MENU_FREE_TEXT | MENU_FREE_RTEXT;
	}
	JS_FreeValue(c, v);
	do_menu(term, mi, ses);
}

/* ------------------------------------------------------------------- addresses */

unsigned char *lx_rewrite_url(unsigned char *url, unsigned char *from)
{
	JSValue a[3], v;
	unsigned char *r;
	if (!plug.cx || is_plugin_url(url) || strchr(cast_const_char url, POST_CHAR)) return NULL;
	a[0] = JS_NewString(plug.cx, "url");
	a[1] = js_str(plug.cx, url);
	a[2] = js_str(plug.cx, from);
	v = vm_call(&plug, 3, a);
	r = js_dup(plug.cx, v);
	JS_FreeValue(plug.cx, v);
	if (!is_plugin_url(r) && !is_web_url(r)) mem_free(r), r = NULL;
	return r;
}

/* Images and frames inside a page must not be able to trigger plugin actions. */
int lx_subresource_ok(unsigned char *page, unsigned char *url)
{
	unsigned char *p;
	if (!is_plugin_url(url)) return 1;
	if (!is_plugin_url(page)) return 0;
	p = cast_uchar strchr(cast_const_char(url + 9), '/');
	return p && !strncmp(cast_const_char p, "/file/", 6);
}

void lx_set_back(int back)
{
	lx_back = back;
}

int lx_margin(struct f_data_c *fd, int xw, int margin)
{
	int unit = F ? G_HTML_MARGIN : 1, want = F ? lx_width : lx_width / 8, m;
	if (!want || fd->parent || xw <= want) return margin;
	m = (xw - want) / 2 / unit;
	return m > margin ? m : margin;
}

/* --------------------------------------------------------------------- startup */

static void load_plugin(unsigned char *dir, char *name)
{
	unsigned char *f = stracpy(dir), *b;
	size_t n, l = strlen(name);
	if (l > 3 && !strcmp(name + l - 3, ".js") && name[0] != '.') {
		add_to_strn(&f, cast_uchar name);
		if ((b = slurp(f, &n, 8 * 1024 * 1024))) {
			JSValue a[4];
			a[0] = JS_NewString(plug.cx, "load");
			a[1] = js_str(plug.cx, f);
			a[2] = JS_NewStringLen(plug.cx, cast_const_char b, n);
			a[3] = JS_FALSE;
			JS_FreeValue(plug.cx, vm_call(&plug, 4, a));
			mem_free(b);
		}
	}
	mem_free(f);
}

static int by_name(const void *a, const void *b)
{
	return strcmp(*(char *const *)a, *(char *const *)b);
}

static void load_dir(unsigned char *dir)
{
	DIR *d = opendir(cast_const_char dir);
	struct dirent *e;
	char *names[500];
	int n = 0, i;
	if (!d) return;
	while (n < 500 && (e = readdir(d))) names[n++] = cast_char stracpy(cast_uchar e->d_name);
	closedir(d);
	qsort(names, n, sizeof *names, by_name);
	for (i = 0; i < n; i++) {
		load_plugin(dir, names[i]);
		mem_free(names[i]);
	}
}

static unsigned char *program_plugins(void)	/* plugins installed with the program */
{
	unsigned char *d = NULL;
	char *e = getenv("LINKS_PLUGINS");
	if (e) d = stracpy(cast_uchar e);
	else {
		char b[4096];
		ssize_t n = readlink("/proc/self/exe", b, sizeof b - 1);
		if (n > 0) {
			char *s;
			b[n] = 0;
			if ((s = strrchr(b, '/'))) *s = 0;
			d = stracpy(cast_uchar b);
			add_to_strn(&d, cast_uchar "/plugins");
		}
	}
	if (d) add_to_strn(&d, cast_uchar "/");
	return d;
}

void lx_init(void)
{
	JSValue a[4];
	unsigned char *d;
	if (!links_home || anonymous) return;
	plugin_dir = stracpy(links_home);
	add_to_strn(&plugin_dir, cast_uchar "plugins/");
	make_dirs(plugin_dir);
	if (vm_open(&plug, NULL, NULL)) return;
	d = program_plugins();
	a[0] = JS_NewString(plug.cx, "libs");
	a[1] = js_str(plug.cx, d);
	JS_FreeValue(plug.cx, vm_call(&plug, 2, a));
	a[0] = JS_NewString(plug.cx, "load");
	a[1] = JS_NewString(plug.cx, "core.js");
	a[2] = JS_NewStringLen(plug.cx, cast_const_char lxrt_core, sizeof lxrt_core - 1);
	a[3] = JS_TRUE;
	JS_FreeValue(plug.cx, vm_call(&plug, 4, a));
	if (d) {
		load_dir(d);
		mem_free(d);
	}
	load_dir(plugin_dir);
}

void lx_shutdown(void)
{
	struct lx_store *s;
	struct list_head *l;
	while (!list_empty(lx_procs)) {
		struct lx_proc *p = list_struct(lx_procs.next, struct lx_proc);
		int i;
		end_program(p->prog, 1, 0);
		for (i = 0; i < 2; i++) {
			if (p->fd[i] >= 0) {
				set_handlers(p->fd[i], NULL, NULL, NULL);
				close(p->fd[i]);
			}
			mem_free(p->out[i]);
		}
		if (p->timer) kill_timer(p->timer);
		del_from_list(p);
		mem_free(p);
	}
	vm_close(&plug);
	foreach(struct lx_store, s, l, lx_stores) {
		l = l->prev;
		del_from_list(s);
		mem_free(s->origin);
		if (s->data) mem_free(s->data);
		mem_free(s);
	}
	if (zip.path) mem_free(zip.path), zip.path = NULL;
	if (zip.data) mem_free(zip.data), zip.data = NULL;
	if (plugin_dir) mem_free(plugin_dir), plugin_dir = NULL;
	if (open_url) mem_free(open_url), open_url = NULL;
}

/* lx.h - page scripts, plugins and focused reading for Links
 * Part of Links Focus, a modified version of Links 2.30. GPL, like Links itself.
 */
#ifndef LX_H
#define LX_H

#define LX_VERSION	"1.0"
#define ALLOW_PLUGIN	4

struct lx_page;

void lx_init(void);			/* start the plugin host; needs links_home */
void lx_shutdown(void);
void lx_page_done(struct f_data_c *fd);	/* page finished loading */
int lx_hold(struct f_data_c *fd);	/* 1: wait for the whole page before showing it */
unsigned char *lx_head(struct f_data *f, unsigned char *head);	/* header override for rewritten pages */
int lx_form_cp(struct f_data_c *fd, int cp);
int lx_click(struct f_data_c *fd, struct link *link);	/* 1: a script handled the click */
int lx_submit(struct f_data_c *fd, struct form_control *form);
void lx_touch(struct f_data_c *fd);	/* a form control changed */
int lx_key(struct session *ses, struct links_event *ev);
int lx_save(struct session *ses);	/* Ctrl+S: submit the form being edited on a plugin page */
unsigned char *lx_rewrite_url(unsigned char *url, unsigned char *from);	/* new string or NULL */
int lx_subresource_ok(unsigned char *page, unsigned char *url);
void lx_plugin_func(struct connection *c);	/* the plugin:// protocol */
void lx_menu(struct terminal *term, void *xxx, void *ses_);
void lx_set_back(int back);		/* the page being opened comes from Back or Forward */
int lx_margin(struct f_data_c *fd, int xw, int margin);
extern int lx_bars;			/* title and status bars visible */

#endif

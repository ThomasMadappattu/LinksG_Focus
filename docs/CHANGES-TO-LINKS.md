# Changes to Links 2.30

Links Focus starts from the released Links 2.30 source. Each changed file has a note at the top. The changes to those files are also on the Releases page as `links-focus-1.0-changed-files.patch`, for reading or for applying to the 2.30 release.

The aim was to leave Links' layout, network and drawing code alone, and to put new work in new files.

## How a page gets to the screen

```
network -> page source -> page scripts -> plugins -> plain HTML -> Links' own layout
                          (page.js)      (plug.js)
```

1. When a page has loaded, `session.c` holds the first layout and hands the source to `lx.c`.
2. If the page has scripts, `lx.c` creates a QuickJS engine for that page alone. `page.js` builds a document, runs the scripts and answers their network requests through Links.
3. `plug.js`, one shared trusted engine, lets each plugin change the document.
4. The result is written back as plain HTML, which Links lays out as usual.

Elements that scripts listen to get an `lxid` number in that HTML. When you click one, `view.c` passes the number to `lx.c`, the script runs, and the page is laid out again.

## New files

| File | Contents |
|---|---|
| `lx.c`, `lx.h` | The bridge between Links and the scripts: engines, page life cycle, requests, cookies, files, programs, zip reading, `plugin://`, keys, menu |
| `qjs.c`, `quickjs/` | QuickJS-ng 0.19.0, unchanged, compiled as one file |
| `lxrt/page.js` | What page scripts see: window, events, timers, fetch, XMLHttpRequest, storage |
| `lxrt/dom.js`, `url.js` | Document fixes and output, addresses, text encoding |
| `lxrt/plug.js` | The plugin system (`links.*`) |
| `lxrt/core.js` | Start page, plugin manager, help, and the F2, F3, F6, F8 and F11 keys |
| `lxrt/notes-lib.js`, `cssstub.js`, `elkstub.js` | Library entry for Notes, and stand-ins for two unused dependencies |
| `lxrt/build.mjs`, `licenses.mjs` | Bundle the above; list the bundled licences |
| `lxrt.inc`, `plugins/lib/notes-lib.js` | **Generated** by `build.mjs`. Don't edit. |
| `plugins/*.js` | Focus, Quiet, YouTube, Books (`epub.js`) and Notes |
| `windows/` | Windows build script and installer |
| `docs/`, `licenses/`, `README.md`, `LICENSES.txt` | Documentation and licences |

## Changed files

| File | Change |
|---|---|
| `session.c` | Holds a page until scripts and plugins have run. Lets plugins replace an address. Checks pictures and frames on plugin pages. Reading column width. Title and status bars can be hidden. Opens the start page instead of the welcome box. |
| `view.c` | Sends clicks, typed text and form submissions to page scripts. Offers keys to plugins first. Ctrl+S submits the form being edited. |
| `html.c` | Reads the `lxid` attribute. `<pre>` text keeps the reading column. |
| `html_r.c` | Treats rewritten pages as UTF-8. |
| `jsint.c` | The empty script functions were removed; `lx.c` has the real ones. |
| `cookies.c` | HttpOnly cookies are recognised, saved and hidden from scripts. Scripts can set cookies. |
| `sched.c` | Web pages can't open `plugin://` addresses. Plugin pages are never served stale. |
| `url.c` | Adds the `plugin` address type. |
| `os_dep.c` | Windows only: starts programs directly through the Windows API, without a console window. Converts paths to Windows form. |
| `dip.c` | Draws line-drawing characters, which the built-in fonts don't have. Diagrams need them. |
| `menu.c` | Adds the Plugins menu. |
| `main.c` | Starts and stops the script system. |
| `default.c` | Settings folder `.links-focus`. Paper-like default colours, used in place of the page's own. |
| `links.h` | Declarations for the above. |
| `Makefile.am`, `Makefile.in` | Compile the two new C files and package the new folders. |

`configure` is unchanged. The certificate list, fonts and translations are the ones in Links 2.30.

## Security design

- A page script can read a reply only from its own site, or when the other site allows it (`Access-Control-Allow-Origin`).
- Page scripts can't request `file:` or `plugin:` addresses.
- Scripts are limited to 5 seconds a run and 192 MB a page. Timers stop 15 seconds after your last action. Automatic page changes are limited to 8 in 30 seconds.
- Books and notes are cleaned of scripts, forms and frames before they are shown.
- A plugin page can load pictures and frames only from the web or from its own `/file/` addresses.
- Plugins are fully trusted.

Known gaps: page scripts share the process with the rest of the browser, so a bug in QuickJS or Links could expose more. There is no Content-Security-Policy, no mixed-content blocking and no SameSite cookie handling.

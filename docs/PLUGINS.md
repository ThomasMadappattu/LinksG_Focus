# Writing plugins

A plugin is one JavaScript file. Put it in the `plugins` folder inside your settings folder (F3 shows the exact path) and restart Links. The five plugins that come with Links Focus are ordinary plugins and good examples; they are in `plugins/` in the source and in the program folder.

A plugin can read and write your files and start programs. There is no sandbox.

## A complete example

Save this as `hello.js`. It adds a page at `plugin://hello/`, a menu entry with a key, and a change to every web page.

```js
const { html, page } = links;

const plugin = links.plugin({
  name: 'hello',                       // lower-case letters, digits and dashes
  title: 'Hello', version: '1.0',
  description: 'Shows how plugins work.',

  // Keys and entries in the Plugins menu
  commands: [
    { key: 'H', title: 'Hello page', run: c => c.open('plugin://hello/') },
  ],

  // Answers plugin://hello/...
  handle(req) {
    if (req.post) {                    // a submitted form
      plugin.store.set('name', req.post('name'));
      return { redirect: 'plugin://hello/' };
    }
    const name = plugin.store.get('name', 'reader');
    return page('Hello', `<h1>Hello, ${html(name)}</h1>
      <form action="plugin://hello/" method="post">
        <input type="text" name="name"> <input type="submit" value="Change name">
      </form>`);
  },

  // Changes web pages before they are laid out
  page(doc, { url }) {
    for (const e of [...doc.querySelectorAll('marquee')]) e.replaceWith(e.textContent);
  },
});
```

Always pass text from outside through `html()` before you put it in a page.

## What `links.plugin()` takes

| Field | Purpose |
|---|---|
| `name` | Required. Also the address: `plugin://name/` |
| `title`, `version`, `description` | Shown on the Plugins page |
| `commands` | List of `{ key, title, when(url), run(ctx) }`. `key` is a letter (capitals count), a symbol, or `F2` to `F12`. `when` limits it to some pages. |
| `handle(req)` | Answers `plugin://name/...`. May be `async`. |
| `page(doc, { url, fresh })` | Change `doc`, or return another document. `fresh()` gives an untouched copy. |
| `url(url, { from })` | Return another address to open instead. |
| `script(url, { page })` | Return `false` to block a script. |
| `leave(url, position)`, `position(url)` | Save and restore the reading position on the plugin's own pages |

`ctx` has `url`, `title`, `open(url)`, `refresh()` and `message(title, text)`.

`req` has everything in `ctx`, plus `path`, `query(name)`, and `post`, which is `null` unless a form was posted, and is then a function: `req.post('field')`.

`handle` returns one of these:

| Return value | Result |
|---|---|
| A string | An HTML page |
| `{ redirect: url }` | Opens another address |
| `{ type: 'image/png', bytes }` | Any other content |
| Nothing | "Nothing here" |

Pictures on a plugin page must come from the web, or from the plugin's own address under `/file/`.

## Helpers

| Call | Result |
|---|---|
| `plugin.store.get(key, default)`, `.set(key, value)` | Settings, kept in `NAME.json` next to your plugins |
| `links.html(text)` | Escapes text for HTML |
| `links.page(title, body)` | Wraps HTML in a page |
| `links.fetch(url, { body, type })` | `await` it. Gives `status`, `headers`, `bytes`, `text()`, `json()`. With `body` it posts. |
| `links.exec([program, ...args], { timeout })` | Runs a program. `await` it for `{ code, stdout, stderr }`. |
| `links.spawn([program, ...args])` | Starts a program and leaves it running |
| `links.find([names])` | Full path of the first program that exists, or `null` |
| `links.readFile(path)`, `readBytes(path)`, `writeFile(path, data)` | Files. Reading gives `null` when it fails. |
| `links.readDir(path)`, `rename(from, to)` | Folders |
| `links.path(p)`, `showPath(p)` | Convert a Windows path or `file://` address for use, and back for showing |
| `links.zipList(path)`, `zipRead(path, name)`, `utf8(bytes)` | Zip archives |
| `links.parseHTML(text)`, `serialize(doc)`, `body(doc)` | HTML to a document and back |
| `links.clean(doc, linkFn)` | Removes scripts, forms and frames from outside HTML before you show it |
| `links.Readability`, `isProbablyReaderable`, `isHidden` | Article extraction |
| `links.currentPage()` | The page on screen |
| `links.lib(name)` | Loads `lib/NAME.js` |
| `links.env(name)`, `home`, `platform`, `version` | Surroundings |
| `links.log(...)`, `console.log(...)` | Writes to the log when `LINKS_LOG` is set |

Programs are started without a shell, so arguments need no quoting. On Windows only `.exe` files can be started.

## Limits

A plugin is stopped if it computes for 30 seconds without a break. Waiting for the network or a program doesn't count. All plugins share one engine with 512 MB of memory. Modules (`import`) aren't available; bundle libraries into one file.

## Testing

Set `LINKS_PLUGINS` to a folder to load the bundled plugins from there instead. Set `LINKS_LOG=1` and watch `log.txt` in the settings folder. Errors also show on the Plugins page.

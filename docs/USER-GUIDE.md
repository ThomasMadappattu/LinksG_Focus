# Links Focus user guide

## Install

**Windows 10 or 11, 64-bit.** Run `Links-Focus-1.0-64bit-install.exe`. On a Snapdragon PC it runs through Windows' x64 emulation. The Start menu gets these entries:

| Entry | What it does |
|---|---|
| Links Focus | The graphical browser |
| Links Focus (text mode) | The same browser in a console window |
| Install video support | Installs mpv, yt-dlp and deno with winget, for YouTube |
| User guide | This page |
| Uninstall | Removes the program. Your settings, notes and books stay. |

**Linux.** Build it from source; see [Building](BUILDING.md). Start it with `./links -g`, or `./links` for text mode.

## Keys

| Key | Action |
|---|---|
| g | Go to an address or a file |
| z or Backspace | Back |
| x | Forward |
| / then n | Find, find next |
| Space, b | Page down, page up |
| Up, Down, Enter | Pick a link and follow it |
| F2 | Start page |
| F3 | Plugins |
| F4 | YouTube |
| F5 | Books |
| F6 | Text width: 640, 800, 1000 pixels, or full |
| F7 | Focus on or off |
| F8 | Scripts on or off for this site |
| F11 | Hide or show the title and status bars |
| F12 | Notes |
| Esc or F9 | Menu |
| q | Quit |

If the cursor is in a text box, letters go into the box. Move off it with the arrow keys first.

## Reading the web

**Focus** (F7) shows only the article when a page has one, with the reading time. On other pages it puts the main text first and moves menus and footers to the bottom.

**Quiet** blocks well-known advertising and tracking scripts, images and frames. It has no key; turn it off on the Plugins page (F3).

**Page scripts** run in an engine built into Links (QuickJS-ng). Links runs a page's scripts, then lays out the result as text. A click on something a script listens to runs that script and lays the page out again. This is enough for many ordinary pages, but it isn't Chrome:

- Modern "web apps" such as Gmail, Google Docs, maps and most social sites won't work.
- ES modules, canvas, video or audio in the page, WebSockets and workers aren't supported.
- Google and other large sign-in pages usually refuse, or need features that aren't here.
- Saved script data (localStorage) lasts only until you close Links.
- A script is stopped after 5 seconds. Timers stop 15 seconds after your last action, so pages come to rest.

If a page misbehaves, press F8 to turn its scripts off. The site is remembered, and listed on the Plugins page.

## YouTube

Press F4 and type a search, or paste a video link. YouTube links on other pages open here too. For each video you get:

- **Play** opens it in mpv. **Audio only** plays just the sound.
- The title opens the description. Chapters play from that point.
- **Read transcript** shows the captions as paragraphs, when the video has them.

It needs `mpv`, `yt-dlp` and `deno`. On Windows use **Install video support**, or run:

```
winget install -e --id shinchiro.mpv
winget install -e --id yt-dlp.yt-dlp
winget install -e --id DenoLand.Deno
```

YouTube changes often. If videos stop working, update yt-dlp first: `winget upgrade yt-dlp.yt-dlp`. If YouTube asks you to "confirm you're not a bot", it is limiting your connection for a while. Waiting usually helps; Links has no way around it.

YouTube's terms generally don't allow playing videos outside its own player or app. Whether to use this is your decision.

## Books

Press F5, or press g and give the path of an `.epub` file. In a book:

| Key | Action |
|---|---|
| ] | Next chapter |
| [ | Previous chapter |
| t | Contents |

Links remembers the chapter and your place in it. The Books page lists what you've opened and how far you are. Books with copy protection (DRM) can't be opened. The book's own fonts and layout are ignored on purpose; pictures are shown.

## Notes

Press F12. Notes are plain Markdown files in `Documents\Notes`, or `Documents/Notes` in your home folder on Linux. You can point it at an existing Obsidian folder under **Settings**. Obsidian plugins, canvases and databases aren't read, but the notes are ordinary files that both programs can use.

| Key | Action |
|---|---|
| e | Edit the note |
| Ctrl+S | Save while editing |
| m | Mind map of the note: its headings, and the notes it links to |
| i | Ask the AI model about the note |
| w | On a web page: save the article as a note in `Clippings` |

What you can write:

- Markdown, with tables, task lists and callouts (`> [!note]`)
- `[[Another note]]`, `[[Note|shown text]]` and `![[picture.png]]`. A link to a missing note creates it.
- `#tags` and `#nested/tags`, `==highlights==`
- Diagrams in a code block:

````
```mermaid
flowchart LR
  Idea --> Draft --> Done
```

```mindmap
Book
  Part one
    Scheduler
  Part two
    Memory
```
````

Diagrams are drawn as text, so they also work in the console. Flowcharts, state, sequence, class, entity and XY charts, pie charts and mind maps are drawn. Other kinds show their source.

**Today** opens the daily note. **Delete** moves a note to `.trash` in the notes folder.

Any `.md` file opens as a formatted page: press g and give its path.

### Local AI

Notes can use a model on your own computer: summarise a note, find ideas and tasks, draw a mind map, suggest links, or answer a question from several notes (**Ask**). Any server with an OpenAI-style address works. Set it under **Settings**:

| Program | Address |
|---|---|
| Ollama | `http://127.0.0.1:11434/v1` |
| LM Studio | `http://127.0.0.1:1234/v1` |
| llama.cpp server | `http://127.0.0.1:8080/v1` |

Your notes go only to the address you set. AI answers can be wrong, and nothing is added to a note unless you choose it.

## Privacy and safety

- Use throwaway accounts for logins. This browser is new and hasn't had a security review.
- Scripts on a page can't read your files, can't read other sites' data unless that site allows it, and can't open plugin pages. Cookies marked HttpOnly are hidden from them.
- **Plugins are different.** A plugin can read your files and start programs. Install only ones you trust.
- Links checks HTTPS certificates. Take its warnings seriously.

## Settings and files

Links' own options are under **Setup** in the menu (Esc). Choose **Save options** there to keep them.

| | Windows | Linux |
|---|---|---|
| Settings folder | `%APPDATA%\.links-focus` | `~/.links-focus` |
| Your plugins and their settings | `plugins` inside it | `plugins` inside it |
| Notes | `Documents\Notes` | `~/Documents/Notes` |

Stock Links uses a different folder, so both can be installed.

Settings that have no page of their own are in the plugin's `.json` file. Close Links before you edit one.

| File | Setting | Meaning |
|---|---|---|
| `youtube.json` | `"height": 1080` | Largest video height (normally 720) |
| | `"thumbnails": false` | No pictures in search results |
| | `"mpv"`, `"ytdlp"` | Full path to the program, if it isn't found |
| `quiet.json` | `"hosts": ["example.com"]` | More sites to block |

## When something goes wrong

- **A page looks broken.** Press F7 (Focus off), then F8 (scripts off).
- **A plugin fails.** F3 shows its message.
- **More detail.** Set the environment variable `LINKS_LOG=1` and start Links. Messages go to `log.txt` in the settings folder.
- **SVG, AVIF and TIFF pictures** aren't shown in the Windows build.

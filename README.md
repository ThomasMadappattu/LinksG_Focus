# Links Focus

A quiet, text-first browser for Windows and Linux. It is [Links 2.30](http://links.twibright.com/) with page scripts, plugins, YouTube through mpv, an EPUB reader and a Markdown notebook added.

![The start page: links to Notes, Books, YouTube, Plugins and Help, and two search boxes](docs/images/start.png)

![A note with a task list, a tag, a link to another note and a flowchart](docs/images/notes.png)

## What it does

| Key | Feature |
|---|---|
| F7 | **Focus** shows only the article, without menus and clutter |
| F8 | Turns a site's JavaScript on or off. Scripts run in QuickJS-ng, inside Links. |
| F4 | **YouTube** search, descriptions and transcripts; videos play in mpv |
| F5 | **Books**: an EPUB reader that remembers your place |
| F12 | **Notes** in plain Markdown, with `[[links]]`, tags, Mermaid diagrams, mind maps and a local AI model if you have one |
| F3 | **Plugins**: each one is a single JavaScript file |

It also runs in a text console.

It isn't a replacement for Chrome or Firefox. Gmail, Google Docs, most social sites and most large sign-in pages won't work. The [user guide](docs/USER-GUIDE.md) has the full list of limits.

## Install on Windows

1. Download `Links-Focus-1.0-64bit-install.exe` from [Releases](../../releases) and run it. It needs 64-bit Windows 10 or 11, installs for your user only, and needs no administrator rights.
2. The installer isn't signed, so Windows may say it protected your PC. Choose **More info**, then **Run anyway**.
3. For YouTube, open the Start menu, choose **Links Focus**, then **Install video support**.

## Build on Linux

On Debian or Ubuntu:

```sh
sudo apt install build-essential pkg-config libssl-dev zlib1g-dev libbz2-dev liblzma-dev \
  libzstd-dev libbrotli-dev libpng-dev libjpeg-dev libwebp-dev libfreetype-dev \
  libfontconfig-dev libevent-dev libx11-dev libxt-dev
mkdir build && cd build
../configure --enable-graphics --enable-utf8 --with-x
make -j"$(nproc)"
LINKS_PLUGINS=../plugins ./links -g
```

[Building](docs/BUILDING.md) also covers the Windows installer.

## Documentation

- [User guide](docs/USER-GUIDE.md): keys, every feature, settings and limits
- [Plugin guide](docs/PLUGINS.md): write your own plugins, with a working example
- [Changes to Links](docs/CHANGES-TO-LINKS.md): every changed and added source file, and how it fits together
- [Building](docs/BUILDING.md): Linux, and the Windows installer

## Status and safety

This is a first release. Most testing was done on Linux and, for the Windows build, in Wine.

The code has had no outside security review, so don't use it for banking or for accounts you'd miss. Plugins can read your files and start programs; install only ones you trust.

## Reporting problems

Open an issue with your system, what you did and what happened. If you can, start Links with the environment variable `LINKS_LOG=1` and include `log.txt` from the settings folder. Read it first and remove anything private, since it can contain addresses you visited.

## Credits and licence

Links is by Mikulas Patocka, Petr Kulhavy, Karel Kulhavy, Martin Pergel and [others](AUTHORS). Links Focus is a separate project, not made or endorsed by them. Please don't send them bug reports about it.

Links and the new code are under the GNU GPL, version 2 or later. Some included libraries have other licences, and the complete program should be passed on under version 3. See [LICENSES.txt](LICENSES.txt).

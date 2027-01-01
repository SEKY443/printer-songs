# Printer Songs

Turn any song into a file that a Bambu Lab A1 plays with its motors, then turn one phone recording of it back into a finished track. Runs entirely in the browser.

Video: [Can You Get Rickrolled by a 3D Printer?](https://youtu.be/aQZS-58LjAA)

![Screenshot](docs/page.png)

## Features

- MIDI files are split by instrument, other audio files by frequency
- One print file and one recording for the whole song
- Automatic alignment, cleaning and mixing, with a volume slider for every track
- Export as a single WAV or as separate tracks
- No server, no uploads, no dependencies

## Usage

1. Download the repository and open `index.html`.
2. Drop in a MIDI or audio file and download the print file.
3. Play it on the printer and record it with a phone placed right beside it, from before the first beep until after the last three.
4. Drop the recording into the page and download your song.

If your browser blocks local files, run `python3 -m http.server --bind 127.0.0.1` in the folder and open http://127.0.0.1:8000.

## Compatibility

Tested on a Bambu Lab A1, with the file sent over the local network. Starting it from Bambu Studio or an SD card, and other Bambu Lab models, are untested. Printers from other brands are not supported.

## How it works

The printer plays tones with the `M1006` command (pitch = MIDI note - 35, time in units of 10 ms). Every motor voice plays one note at a time, so the song is divided into tracks that are played one part after another, up to two at once. Three beeps before each part let the page find, align and separate the tracks in the recording.

## Development

Plain JavaScript, no build step. `engine.js` does the processing, `app.js` is the interface.

```sh
node --test test/engine.test.js
```

## License

[MIT](LICENSE). The font in `font/` is Google Sans Flex, licensed under the [SIL Open Font License](font/OFL.txt).

Not affiliated with Bambu Lab.

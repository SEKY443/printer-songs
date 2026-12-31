# Printer Songs

**Make your 3D printer sing.** A web page that turns any song into a file for a Bambu Lab A1, and one
phone recording of the printer back into a finished song. Every sound comes from the printer's motors.

![The page with the example song](docs/page.png)

## How to make a song

1. **Drop in a song.** A MIDI file is split by instrument. Any other sound file is split by
   frequency, voices included.
2. **Print it.** The page makes one file that plays every track, one part after another. Nothing is
   heated, moved or extruded; the motors only vibrate.
3. **Record it once**, with any phone right beside the printer, from start to end.
4. **Drop the recording into the page.** It finds the three beeps before every part, cuts, lines up,
   cleans and stacks the tracks, and gives you the finished song.

Everything happens in your browser. There is no server, and the page's security policy does not
allow it to send anything.

## Start the page

Download this repository (**Code > Download ZIP**), unpack it and open `index.html`. There is nothing to
install or build. If your browser is strict about local files, start a small server in the folder and
open http://127.0.0.1:8000 :

```sh
python3 -m http.server --bind 127.0.0.1
```

"Ode to Joy" is built in, so you can try everything without a file of your own.

## MIDI or ordinary music?

| | MIDI file | MP3, M4A, WAV ... |
|---|---|---|
| Split by | instrument | frequency |
| Sounds like | a small motor orchestra | a robot radio; voices can be recognised |
| Playing time | about 24 minutes for a full 3:30 song with 35 tracks | about 3 minutes for every 12 seconds of music |
| Best for | whole songs | short pieces, 10 to 30 seconds |

## Tips for a good recording

- Put the phone **right beside the printer**, not on another table. In a test with the phone farther
  away, a third of the lowest notes nearly disappeared in the room noise.
- Do not move the phone while it records.
- A quiet room helps, but it need not be silent: every note is filtered on its own.
- Start recording before the first beep and stop after the last three beeps.

## What has been tested, and what has not

| | |
|---|---|
| Pitch, timing, volume and loudness of the motors | measured on **one** Bambu Lab A1 |
| Recording one track at a time and stacking | done with a real printer and phone |
| Two tracks at once | worked on the real printer with the built-in example (one recording, 16-second song) |
| Splitting ordinary music by frequency | worked on the real printer with one 12-second piece in 24 layers |
| Starting the file from Bambu Studio or from the SD card | not tested |
| Other Bambu printers | not tested |
| Printers of other brands | will not understand the file |

## Please be careful

- **It is loud.** Start with a low volume, by day.
- Empty the print bed first. Use it at your own risk; long-term effects on the motors are unknown.
- If you turn on Developer Mode to send files over the network, turn it off afterwards. While it is on,
  anybody in your network who has the access code can control the printer.
- Only use music you are allowed to use. A recording of your printer playing somebody's song is still
  their song.

## How it works

- `M1006` is the command behind the printer's own start and finish tunes. It plays up to three
  tones for a given time. Pitch number = MIDI note - 35, time unit = 10 ms.
- One motor voice plays one note at a time, so chords are divided among several tracks. Two tracks
  share a part when their notes can be told apart afterwards.
- Every new command restarts the vibration. Tones shorter than about 60 ms lose their pitch, so
  loudness changes inside a note are left to the page.
- The beeps before each part also correct the small difference between the printer's clock and the phone's.
- In the frequency route, each layer follows the strongest tone in its band. The page restores the
  loudness curve from the original when it puts the layers together.

| File | |
|---|---|
| `engine.js` | all the calculations; no dependencies, runs in the page and in Node |
| `app.js`, `index.html`, `style.css` | the page |
| `test/` | tests with a pretend printer: `node --test test/engine.test.js` |
| `font/` | Google Sans Flex, SIL Open Font License, see `font/OFL.txt` |

## Background

The idea: give the printer a MIDI file, let the motors vibrate the notes, start with a calibration
note so that the recordings are easy to line up, and stack them. This page does the cutting and
stacking that was done with scripts at first.

## Rights

The code is under the MIT License, see `LICENSE`. Google Sans Flex in `font/` is under the SIL Open Font License. "Ode to Joy" is by Beethoven and in the
public domain; the short arrangement was made for this page. This project is not connected with Bambu Lab.

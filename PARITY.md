# Rehearsal behavior and validation

| Workflow | Status | What to verify |
| --- | --- | --- |
| Open an arrangement with no account | Implemented | Discover the configured Nextcloud folder, find a title with search, and reopen it from a copied address. |
| Read sheet music with lyrics | Implemented | Open an arrangement, display all staves or one part, and check its notation and lyrics. |
| Rehearse a passage | Implemented | Jump to a measure, use count-in or click, set a measure range, reduce speed, and verify that playback wraps. |
| Isolate or emphasize a voice | Implemented | Solo a voice, focus it within the ensemble, mute another voice, and change levels during playback. |
| Hear voice exports | Implemented | Choose TeachMe for a matching part, play and seek within the score, and switch between synthesized and exported sound. |
| Show and navigate notation | Implemented | Use responsive scroll or horizontal layout, zoom, auto-follow, fullscreen, and measure navigation. |
| Change pitch | Implemented | Transpose the score and synthesized sound by semitones. |
| Resume preferences on another device | Implemented | Generate a code, link a new browser, edit settings on either device, and unlink it. |
| Choose theme and accent | Implemented | Change theme and accent and reload to verify the current browser remembers them. |
| Read-only share integration | Deliberate design | The host configures a Nextcloud folder. Browsers do not upload, edit, or remove arrangements. |
| PDF-specific page layouts and overlays | Different format | Notation is rendered from score data. Fullscreen, zoom, staff layout, measure navigation, and part selection cover reading workflows. |
| Adjust local timing of a score-associated recording | Implemented | In **Score audio → Adjust local timing**, adjust a passage, set a matching score-beat/recording start point, preview, and save the warp. |
| Edit score notation, lyrics, or score metadata | Outside rehearsal scope | Authoring remains in the score editor. |
| Align informal rehearsal audio | Outside rehearsal scope | Use TeachMe stems from the arrangement’s exported timeline. |
| Dedicated waveform and beat timeline editor | Outside rehearsal scope | The score cursor and measure controls are available for navigation and looping. |
| Tablet and mobile touch | Implemented in browser layout | Check narrow widths, score scrolling and slider reachability. Engine-specific behavior on physical Safari devices may differ. |

The browser suite uses a small original MusicXML exercise for reproducible control and error tests. Validate large arrangement layout, repeat passages, and stems against the administrator’s own read-only test share. Timing differences between an arrangement and audio from a different revision are treated as data differences.

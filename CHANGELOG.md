# Changes

Newest first. Each version is the one in `skills/video-remake/openfilm.json`, tagged `v<version>`.

## 1.1.1

Works in OpenFilm 0.5.3 as well: it reads OpenFilm's film and media skills with a command each, as 0.5.3's
`openfilm skill` reads one skill at a time (1.1.0 named both in one command, so 0.5.3 gave it only the film's).
Everything else it runs is in 0.5.3 already: it needs no newer OpenFilm.

## 1.1.0

What the agent reads is English throughout, as every OpenFilm skill: the description no longer ends in a list of
Chinese phrases, and the table of requests says what people mean in English, in whatever language they ask. The
description is shorter (about 450 characters), and its first sentence says on its own what the skill is for.

It follows OpenFilm's agent loop: before making a film it reads OpenFilm's film and media skills in one command
(`openfilm skill openfilm/film openfilm/media`), its media come from `openfilm media get`, the film renders with
`openfilm film render`, and `measure` is spelled out once, with where it writes. `compare` quotes a run of shared words
in plain quotes.

## 1.0.1

Its page in OpenFilm opens with the comparison playing: the original on the left, the remake on the right, silent
(`media/preview.mp4`, its first picture `media/cover.jpg`), and says where the original is from. The README's animated
comparison is GitHub's alone now and lives in `docs/media/`, so the skill carries the comparison once, as that video;
the Community page's README says what the video above is.

## 1.0.0

The first version. Its name is video-remake (视频复刻 in Chinese). Made and tested with Claude Opus 5.5 as the agent.

Give it a video and say what you want from it: the same video with your content (your product, app, people, words,
topic, footage, brand), an exact copy, only some of it (its pace and cuts, captions, colour, camera), several
references mixed, another length, shape or language, many versions, a small change to a finished film, or a
breakdown. The request is said back in a line, planned in one table with the price of anything paid, made in layers
(pages on top, your footage and photos under them, generated shots last) and checked beside the original.

`skills/video-remake/scripts/measure.mjs` reads a video to the frame with only Node.js and ffmpeg:
- `study`: every cut, each shot's camera and how it was made, the text on screen, the sound (loudness, voice, music),
  and a storyboard of every shot;
- `captions`: the caption track, each line's time, place, size, colours and entrance;
- `sheet`, `motion` and `alike`: a stretch's frames on one picture, a shot's camera as keyframes for a photo to move
  the same way, candidates ranked against a crop;
- `compare`: a remake against the original on what was asked, both side by side, and whether anything of the original
  is still in it.

Outside OpenFilm's own app it runs `npx -y openfilm@latest` first, so nothing else has to be installed with it. The
READMEs are written once a language in `docs/readme/` and made into GitHub's and the Community page's by
`node scripts/readme.mjs`.

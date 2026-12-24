# Framelite

Standalone Windows desktop app that compresses videos to a **hard max file size**. Dark mode, no sidebar, tabs: Compress, History, Settings.

- Stack: Electron + bundled ffmpeg/ffprobe (`ffmpeg-static`). No Claude or internet needed at runtime.
- Bitrate is computed from duration, audio and target size, then encoded two-pass (libx264, or libx265 in Advanced) with a 3% safety margin.
- After encoding, the size is verified. If over the limit, it re-encodes at a lower bitrate (up to 5 tries) and never delivers an oversize file. Originals are never modified.

- Queue: pause/resume and cancel on each row; right-click to move a file to the top or up one, or to preview 10 seconds at the planned quality.
- Each running job shows GPU or CPU. A notification appears when the queue finishes, with an optional sleep or shut down.
- In-app updates from GitHub Releases. To ship an update, bump `version` in package.json and push a tag such as `v0.2.1`.

## Develop
    npm install
    npm start
    npm test

## Build the Windows installer
    npm run dist     # outputs dist/Framelite Setup *.exe
Or let GitHub Actions build it (Actions > Build Windows > artifact).

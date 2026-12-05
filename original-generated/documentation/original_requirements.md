# Original Requirements:

``````````
# ReelFlow — Personal Video Editor

**Product requirements and benchmark contract v2.0 — 25 November 2026**  
**Status:** Candidate for freeze. Both development agents must receive the same frozen contract.  
**Audience:** Software development agents, human competitors and independent evaluators.

## 0. Product definition

ReelFlow is a self-hostable browser-based non-linear video editor for an individual creating their own videos. After signing in, the user opens or creates a project and works in a visual editing environment: importing media, arranging clips on a timeline, positioning elements on the preview canvas, applying effects and transitions, editing audio and producing a finished video.

The editor is the product. Its quality depends on responsive, intuitive, direct manipulation of the composition, not on the number of administrative screens or exposed data records. A technically functional application that requires the user to assemble a timeline through forms instead of manipulating it graphically does not meet this contract.

Each account is private. Multiple people may independently register and use the installation, but there is no collaboration, organization, workspace membership, invitation, sharing, role hierarchy or account administration interface. Automated production workflows, DAGs, inbound/outbound webhooks and scheduled executions are outside scope. Other non-goals include generative AI, speech transcription, social publishing, payments, mobile-native apps, third-party effect plugins and arbitrary scripting. Demo-specific credentials, reset features, test data and explanatory demo notices are not product features.

**Contract interpretation.** Every numbered requirement is mandatory unless marked MAY. This document is self-contained; no external product, vendor documentation, prototype, evaluator example or reference implementation adds requirements. Implementations must use React for the browser application and SQLite for persistent application data. Other implementation choices are free. Media bytes may be stored outside the database. Open-source dependencies may be installed; runtime must not depend on paid services, public internet access, external identity providers or hosted rendering. The benchmark evaluates an actual working application, not mocks, screenshots, self-reported coverage or authored tests.

## 1. User experience and navigation

### RF-UX-01 — Application structure

The application has exactly two primary authenticated screens: the **personal project library** and the **video editor**. Login and registration precede them. Successful authentication takes the user directly to the project library. Opening or creating a project opens its editor. Returning to the library must not silently lose unsaved changes.

Project-specific commands are available only when meaningful. The library must not display empty Editor, Productions or Portable projects tabs. There are no standalone media management, effects management, track management, production management, template administration or settings dashboards.

Production configuration and portable project import/export use contextual dialogs; production progress and results use an editor side panel. Account identity and sign-out are accessible through a compact account control. Reusable templates are available from project creation and can be saved from the editor, not through a separate administration area.

### RF-UX-02 — Editor layout

At the reference desktop viewport (1440 × 900), the editing screen must provide the following spatial arrangement. The user must be able to see the preview and manipulate the timeline together without navigating away.

```text
┌─────────────────────────────────────────────────────────────────────┐
│ Back to projects · Project name · Save state · Save / Undo / Redo  │
│                                      Portable export · Produce      │
├──────────────────┬───────────────────────────┬──────────────────────┤
│ Media library    │                           │ Contextual inspector │
│ Upload / drop    │       Preview canvas      │ Project / Clip       │
│                  │                           │ Effects              │
│ Media thumbnails │                           │ Transitions          │
│ + item controls  │ Playback · Frame timecode │ Captions             │
├──────────────────┴───────────────────────────┴──────────────────────┤
│ Tracks  + Visual  + Audio  Cut  Add volume point    Zoom  Fit all  │
├──────────────────┬──────────────────────────────────────────────────┤
│ Track headers    │ Time ruler and draggable playhead               │
│ Name / controls  │ Clips, transition markers, audio envelopes       │
│ Name / controls  │                                                  │
│ Name / controls  │                                                  │
└──────────────────┴──────────────────────────────────────────────────┘
```

The media library occupies the left region, preview the central region, and the contextual inspector/tool drawers the right region. The multitrack timeline spans the lower region, with the timeline toolbar directly above it. Track headers align with their corresponding rows and remain identifiable during horizontal timeline scrolling. The upper editing areas and timeline must have sufficient usable space at the reference viewport. The media library and inspector/tool drawers must be collapsible. Production opens as a contextual side panel, not a new page.

The project toolbar provides the project name, save state, save, undo/redo, portable project export and Produce. Transport controls and the current timecode are grouped with the preview. Icons have clear accessible names or tooltips. Panels may scroll independently when content exceeds their space. Essential editor controls must not be buried beneath long forms, raw identifiers, logs or instructions.

### RF-UX-03 — Interaction and visual feedback

Dragging is a required primary editing method, not an optional enhancement. The user must receive visible feedback during dragging, trimming, snapping, canvas manipulation and audio-envelope editing. Timeline selection, preview selection and the inspector represent the same composition and selected object. Changes in one region must update affected regions immediately, without reload or a separate management operation. Keyboard equivalents and numeric inputs complement direct manipulation rather than replacing it.

The user must be able to complete ordinary editing entirely through the browser UI without writing JSON, invoking APIs, using developer tools or editing files. Keyboard navigation, visible focus, meaningful labels, tooltips and actionable error messages are required. Unavailable actions are disabled with an understandable explanation. No essential state is communicated solely by color. Internal revision IDs, asset hashes, job IDs and storage paths are not normal creative UI labels.

## 2. Personal projects and media library

### RF-ID-01 — Personal account

Register with a unique email and password, sign in, see the signed-in identity and sign out. Email uniqueness uses trimmed ASCII case-insensitive comparison. Passwords must use salted expensive one-way password hashing; sessions must be unguessable and logout immediately invalidates the session. Account access is the only human authorization model: all private projects, templates, sources, previews, packages and productions belong to one account. Every server-side operation and media download checks that ownership. An identifier or URL alone must not grant access to another account's content.

### RF-PR-01 — Personal project library

The library must allow the user to create, browse, search, sort by last modification, open, rename, duplicate and delete their own projects. Provide grid and list views. Each project item shows its name, representative preview thumbnail when available, last modification, duration, resolution and frame rate. Use an honest placeholder if a thumbnail cannot be generated. Creation requires a name and allows selection of supported frame rates; the default project is 1280×720 at 30 fps. Deletion requires confirmation. Duplication creates an independent editable composition; immutable sources may be shared within the same account. Deleting or duplicating one project must not change another project.

### RF-AS-01 — Editor media library

The media library is an editing panel inside the active project. The user can import local files by file selection or by dropping files onto the upload area. Each item shows a meaningful filename, identifiable thumbnail and media type. Video thumbnails represent actual source frames, image thumbnails represent the image, and audio items have a recognizable audio thumbnail or waveform. Uploading, processing, ready and failed states must be distinguishable; a failed media item cannot masquerade as ready.

Each media item provides local controls to preview, add at the playhead, inspect properties and delete. Dragging the item onto a compatible timeline track inserts it at the drop position. Source preview must allow image inspection or video/audio playback, without changing the project composition. Media properties include source duration where applicable, dimensions where applicable and audio presence. The SHA-256 digest is available to the evaluator through documented operations, not displayed as the item's name.

### RF-AS-02 — Media persistence and validation

Accepted source bytes must remain immutable, retrievable and owned by the uploading account. Filenames are not identities. A second file with the same name must not overwrite the first. Validate actual decodable contents, media type, dimensions, frame rate, duration and size against §10, not just the file extension. Reject corrupt, unsupported and oversized inputs without creating a usable asset or consuming committed source quota. Upload completion means both original bytes and metadata are durably retrievable.

Only ready media can be included in a committed production. A source referenced by a saved project, retained revision, template or pending production must not be deleted while that reference is needed. Unreferenced media can be deleted from the library. Storage quota is per account; simultaneous uploads cannot exceed the limit through a race.

## 3. Composition and direct timeline editing

### RF-PR-02 — Project settings and time model

A project has a 1280×720 landscape canvas, selected frame rate of 24, 25 or 30 fps and configurable canvas background color (default black). Project settings are edited in the inspector. The project frame rate governs the time ruler, frame stepping and frame-aligned editing. The user may change frame rate on an existing project; preserve timing in seconds to the nearest new frame and reject a conversion that would produce invalid clip intervals rather than silently corrupting the composition.

There are exactly four editable clip types:

| Clip | Contents | Track |
|---|---|---|
| Video | Video source, optionally including its embedded audio | Visual |
| Image | Still image source | Visual |
| Audio | Sound source or detached video audio | Audio |
| Caption | Literal multiline text, including titles, labels and imported subtitles | Visual |

A track is visual or audio. Visual tracks layer bottom-to-top; the visually highest track in the timeline is the top compositing layer. Audio tracks are mixed. Clips have a stable identity, start position and positive duration on the selected project's integer frame grid. Time intervals are start-inclusive and end-exclusive. Video and audio also specify a source trim start. Source trimming is expressed in source time (not assumed to have the same frame rate as the project). The latest clip end determines project duration. Gaps display the canvas background and contribute silence. Transitions do not extend project duration. No visual clips overlap on the same track; distinct tracks may overlap. Audio may overlap across tracks. No time-based clip can extend outside its decoded source duration at its selected playback speed.

### RF-PR-03 — Timeline structure and toolbar

Display a horizontal time ruler with a draggable vertical playhead and stacked track rows. Clip blocks must occupy positions and widths proportional to actual start time and duration. A clip displays its identity through its name/text and recognizable media representation where space permits. Video and image clips show thumbnails, captions show their text and audio clips show waveforms. The selected clip and transition must be visually distinguishable.

Directly above the timeline provide **Add visual track, Add audio track, Cut, Add volume point, Zoom and See it all (fit timeline)**. Cut acts at the current playhead on selected eligible clips. Add volume point acts on the selected audible clip or audio track at the playhead. Zoom adjusts horizontal time scale; fit shows the entire composition. The timeline supports horizontal and vertical scrolling without losing track identity or the common time scale. Zoom must reach a level at which individual project frames can be targeted for precision edits.

### RF-PR-04 — Tracks and track headers

Each track header provides its name and local controls for locking, muting, renaming and reordering; visual tracks additionally provide show/hide. Tracks can be reordered directly by dragging their headers and through explicit up/down actions. A higher visual track draws above lower tracks. Locked tracks cannot be modified by clip moves, trims, cuts, deletion or effects until unlocked; locking does not remove their content from playback or export. Hidden visual tracks do not contribute pixels; muting independently controls their audio contribution. Audio tracks do not need visual visibility controls. Tracks can be added and removed through the timeline toolbar or context menu; removing a nonempty track requires confirmation.

Each track is independently vertically resizable by dragging its lower boundary. It must have a compact overview height at which the track identity and clip spans remain legible, and an expanded height with substantially more room for precise clip and audio-envelope editing. Neighboring rows remain aligned with their headers and shift accordingly. Height changes alter the editor view only, never the video composition. The timeline must remain usable when several tracks are collapsed or expanded.

### RF-PR-05 — Move, trim, insert and cut

Drag media from the library to insert a clip on a compatible track. Drag an existing clip by its body to change its timeline start or move it to a compatible track. Drag its left or right edge to trim or extend it. Video/audio left-edge trimming adjusts the source trim; image and caption edges change their display duration. Dragging and resizing must be frame-aligned and cannot commit negative positions, zero durations, source overruns, incompatible placements or overlaps on the same visual track. Invalid placements must be evident and leave the last valid edit intact.

Drag or click the playhead along the time ruler to seek; the preview and timecode follow. To cut, select a clip, place the playhead strictly inside it and press Cut in the toolbar or its equivalent shortcut/context action. The two resulting segments occupy the original interval, and for time-based media the second segment starts at the corresponding source time. Existing appearance, playback speed and audio envelope must be preserved on the resulting segments, with fades and other time-dependent properties adjusted to preserve the original result where applicable. No frame is inserted or lost by an unmodified cut. Cut must work for all four clip types and support selected eligible clips across tracks.

### RF-PR-06 — Snapping and selection

When a moving or resizing clip edge approaches another clip boundary, the playhead or a timeline marker, it snaps to that exact time when the placement is valid. Show a visible alignment guide; snapping occurs only within a small screen-space proximity, not across arbitrary gaps. Holding Alt while dragging temporarily disables snapping. Dragging the playhead also permits precise boundary alignment. Provide single and multiple selection, and allow moving selected clips together while preserving relative positions. The user can group/ungroup selected clips for coordinated movement without changing their content or timing. Users can add, move and delete timeline markers; markers are editing aids, not exported graphics.

### RF-PR-07 — Editing actions and context menus

The user can copy clips, paste at the playhead, delete clips leaving a gap, or explicitly ripple-delete a clip to close its gap on that track. Ripple deletion shifts later clips on that track by the removed duration without changing their relative spacing; other tracks do not move. Grouped items and locked tracks must not be modified implicitly by a ripple action that cannot preserve their required constraints.

Right-click menus appear beside the target. They must contain relevant actions rather than duplicates of unrelated tools:

| Target | Required actions |
|---|---|
| Clip | Cut at playhead, copy, delete, ripple delete, open inspector; visual clips additionally Add effect; video with embedded audio additionally Detach audio |
| Track header | Add track, rename, remove, lock/unlock, mute/unmute, reorder; show/hide for visual tracks |
| Empty timeline | Paste, add caption at playhead, add track |
| Transition | Edit duration, change type, remove |
| Volume point | Delete point |

Actions respect the current selection, track locks and media compatibility. Provide keyboard alternatives for clip selection, move by one frame, trim, cut, delete, copy/paste and context menu access. Arrow keys can step the playhead; Home/End go to composition bounds. Escape cancels an active gesture. Exact additional shortcut assignments are free.

### RF-PR-08 — Undo, redo and saving

Provide at least the last 20 reversible composition editing commands within an open editing session. A completed drag or resize is one undoable action, not one per pointer movement. Timeline, spatial, audio, effect, transition, track and caption edits participate in undo/redo; editing a new project must not undo another project's changes. A new edit after undo discards the redo branch. Selection, viewport zoom, track height and playhead movement are view operations, not composition edits.

Save persists the full composition, including settings, track order/states, clips, transformations, audio envelopes, effects, transitions and captions. Show saved/unsaved state and actionable save errors. Each successful composition save creates an immutable, monotonically numbered project revision. A stale save from a second tab against an outdated revision must not silently overwrite a newer revision. Reopening or reloading a saved project restores its composition, including all source references. Internal revision history is not a separate user-facing management section.

## 4. Preview canvas and spatial editing

### RF-PR-09 — Playback and compositing

The central canvas shows the actual composition at the playhead, scaled to fit the preview region without stretching. Play/pause, seek, previous/next frame, beginning/end and a current frame timecode are required. Playing advances through the actual composition with synchronized audio, captions, track ordering, transitions, effects and transformations. Scrubbing updates the displayed frame. The preview must use real source content and must not substitute a stock video, static placeholder or unrelated animation for a working composition. Preview resolution may be reduced internally for responsiveness, but geometry and edit semantics must match the output.

For every frame begin with the selected opaque canvas background, then composite active visible visual tracks bottom-to-top. Videos and images use uniform contain or cover fitting within their transformed rectangle (contain preserves the entire source, cover fills by centered crop); do not stretch a source by default. Captions draw as text and optional background. Respect crop, opacity, rotation, flip, fades, effects and transparency. Pixels outside the canvas are clipped. Selection frames, handles, guides and other editor decorations must never appear in produced video.

### RF-PR-10 — Manipulate objects on the canvas

The user can select an active visible video, image or caption in the preview, drag it freely to a new spatial position and resize it using visible selection handles on the sides and corners. The selection can also originate in the timeline. Overlapping objects follow compositing order for hit selection; selecting a lower-layer object from the timeline must still permit editing it on the canvas. Locked objects cannot be manipulated. Canvas dragging changes spatial placement only; timeline dragging changes time placement only.

Video and image resizing changes their displayed rectangle; caption resizing changes font size. The inspector displays corresponding coordinates and dimensions or font size and updates during the gesture. Positions and dimensions are independent of browser zoom and preview size; use canvas-relative values. Provide alignment guides when a visual element approaches the canvas center or edges. The user can reposition and resize without manually entering numeric values. A completed gesture is saved as an ordinary composition edit and participates in undo/redo.

## 5. Contextual inspector, captions and effects

### RF-PR-11 — Contextual inspector

The right-hand inspector exposes project settings when no clip is selected and relevant properties for the selected clip when there is a selection. The user must not open a separate clip management screen. The inspector exposes clip timing, appropriate properties and applied effects, with meaningful labels and units. Changes appear in the canvas immediately. An Apply/Cancel mechanism commits or discards pending inspector edits; pending values must not silently become part of a production without being committed. Direct manipulation and inspector edits must remain synchronized.

Video/image properties include position (X/Y as canvas percentages), dimensions, contain/cover fitting, crop, rotation, horizontal/vertical flip, opacity and clip fade-in/out. Rotation is in degrees; crop specifies the portion of the source retained; opacity ranges from 0 to 100%; fades are specified in project frames, with zero meaning no fade. Visual fades linearly vary the clip's opacity from/to zero; lower layers remain visible through transparency. Each fade must fit within the clip. Video playback speed supports 0.5×–2×, default 1×; changing speed preserves the selected source interval and changes timeline duration, including embedded audio speed, and must respect placement limits. Audio properties are specified in §6. Fields irrelevant to the selected type are not presented as working controls.

### RF-PR-12 — Captions and titles

A caption is a visual clip, used equally for titles, labels, text overlays and subtitles. Create captions through the inspector's Captions tool: enter multiline text and duration, choose a compatible visual track and Add at playhead. The resulting clip can be moved, resized in time, cut, copied and deleted like other visual clips. Import timed SubRip (.srt) captions from a local file or pasted content. Interpret SubRip start/end timestamps on the project time grid and create editable caption clips with the entered text. Reject invalid timestamps or placements without silently losing captions.

The caption inspector exposes literal text, font family, bold, italic, font size, X/Y position, text color, background color and background opacity. Provide a locally available selection of fonts (at least a sans-serif, serif and decorative font) so rendering does not require internet access. Text is multiline and rendered literally, never evaluated as HTML or code. Dragging the text changes X/Y, and the selection's eight handles change its font size. Captions have clip fades, opacity and applicable effects. Preview and output must use the same chosen font and styling. Text and background placement must follow the canvas coordinates rather than being restricted to center/bottom presets.

### RF-PR-13 — Effects library and effect stack

The inspector offers the following thirteen built-in visual effects. The user adds an effect by clicking it with a compatible clip selected or dragging it from the effect library onto a timeline clip. Applied effects appear as an ordered stack on the selected clip. The user can configure parameters, reorder effects, remove effects and preview the result. Multiple effects on one clip are applied in displayed order. An effect modifies that clip, not every clip referencing its source. Unsupported clip/effect combinations are disabled with an explanation. Video and image clips support all effects; captions support the same list except Gaussian blur, Pixelate and Chroma key.

The following parameter ranges are the required supported domain. Defaults should be neutral where a neutral value exists, except effects whose addition is intended to visibly transform the clip. Mathematical values define the operation, not an implementation library; clamp computed channel values to the valid range.

| Effect | Adjustable parameter and visible behavior |
|---|---|
| Brightness | -100 to +100%; additive darkening/brightening of normalized RGB channels |
| Contrast | 0–200%; scale difference from mid-gray; 100% unchanged |
| Saturation | 0–200%; scale chroma around luminance; 0% grayscale, 100% unchanged |
| Hue shift | -180° to +180°; rotate hue without changing neutral gray |
| Exposure | -2 to +2 stops; multiply linear-light RGB by 2 to the power of stops |
| Gamma | 0.5–2.0; normalized RGB raised to reciprocal gamma, 1 unchanged |
| Grayscale | 0–100% mix from original to luminance-only RGB |
| Sepia | 0–100% mix from original to warm brown monochromatic treatment |
| Gaussian blur | 0–20 output pixels radius; spatial Gaussian smoothing, 0 unchanged |
| Sharpen | 0–100% strength; increase local edge contrast, 0 unchanged |
| Vignette | 0–100% strength; progressively darken toward corners, center preserved |
| Pixelate | 2–32 output pixels block size; replace each block by its average color |
| Chroma key | Select key RGB color, tolerance 0–100%; make sufficiently similar colors transparent to reveal lower tracks |

Effects are non-destructive. Color effects must preserve existing transparency unless their defined operation changes it (chroma key). Output must reflect the actual selected effect and parameters; CSS-only preview changes that disappear in MP4 export do not satisfy the contract. Exact kernel, color-space approximation, sepia coefficients and vignette curve are free provided the specified visible behavior and preview/output consistency hold.

## 6. Audio editing

### RF-AU-01 — Audio mixing and detachment

Audio clips and embedded video audio contribute to the composition at their actual timeline positions and source trims. Videos without audio contribute silence. The user can detach embedded video audio using its context menu, creating an independent audio clip on an audio track with matching time interval, source trim, speed and audible content. The original video no longer contributes that embedded sound. The detached audio is editable and independently movable, trimmable, cuttable and deletable. Detachment must not create duplicate audible output and must be undoable. Track mute and clip mute suppress their corresponding audio. Detached media does not need to duplicate the underlying source bytes.

### RF-AU-02 — Gain, fades and volume envelopes

Display actual audio waveforms for audio clips, including detached audio. Provide clip and track volume control with 0–100% linear gain; 100% is unchanged, 0% is silence. Audio fades ramp linearly in amplitude, with duration from 0 to 2 seconds constrained by clip duration. The user can add a volume point by double-clicking the audio clip or track, or by using Add volume point at the current playhead. Each envelope point has a time and gain. Dragging horizontally changes time, dragging vertically changes gain; points cannot cross their respective clip bounds or create ambiguous duplicate times. Display the envelope line, control points and current gain feedback. Right-click or Delete removes a selected point. Interpolate linearly between points and hold the nearest value outside the defined points. With no points, envelope gain is 1. Multiply clip gain, clip envelope, fades and track gain/envelope to obtain effective gain. Trim and cut must preserve the surviving portion of an envelope. Expanding track height increases the available vertical control precision without changing gain.

Mix concurrent audible sources, retaining source-to-output timing, and use sensible limiting to avoid clipping. Preview must reflect the actual mix, mutes, fades and envelope changes; produced audio must do so as well. Audio levels are not just decorative UI lines.

## 7. Transitions

### RF-TR-01 — Transition library and manipulation

The editor's Transitions drawer provides nine built-in transition choices, with meaningful names and visual representations. Select a clip and choose a transition at its adjoining cut, drag a transition directly onto a cut, or place the playhead at a cut and choose a transition. A cut here means the shared boundary of adjacent visual clips on the same track. The applied transition appears as a selectable marker on the timeline at that boundary. The inspector allows changing its type and duration, adjusting relevant parameters (including dip color) and removing it. Invalid targets are visibly rejected. Moving or deleting a clip must remove a transition whose adjoining cut no longer exists, not leave an orphan transition. An undo restores the associated edit and transition.

### RF-TR-02 — Transition behavior

Transitions modify the visual change between the two adjoining clips without moving clips, changing their source trims or extending the composition. The duration is expressed in project frames, from at least two frames up to the smaller of two seconds and the available adjoining clip durations. The transition window is centered on the cut (for an odd duration, the extra frame is on the incoming side) and must fit both adjacent intervals without overlapping another transition window on that track. Outside the window, normal clip rendering applies. Within it, render the outgoing and incoming clips as layers with the respective transformations and effects; sample each at the relevant timeline time, holding its boundary frame if the time is outside its active interval. The transition progresses monotonically from the outgoing to incoming picture. A transition changes picture only; normal audio editing determines the soundtrack.

| Transition | Visible behavior |
|---|---|
| Cross-dissolve | Linearly blend outgoing and incoming images |
| Pixelate | Increase pixel-block size on outgoing image, switch to pixelated incoming image at midpoint, then reduce block size to normal |
| Fade through black | Fade outgoing to black, then black to incoming |
| Fade through white | Fade outgoing to white, then white to incoming |
| Wipe left | Reveal incoming from right toward left while outgoing remains stationary |
| Wipe right | Reveal incoming from left toward right while outgoing remains stationary |
| Slide left | Incoming enters from right as outgoing slides left |
| Slide right | Incoming enters from left as outgoing slides right |
| Dip to solid color | Fade outgoing to the selected solid RGB color, then fade to incoming |

For fade-through/dip transitions the selected solid color is reached at the midpoint or nearest central frame. Slide and wipe directions describe actual movement of the boundary or picture. The preview and produced video must reproduce transition duration, type, direction and parameters; a label or static icon does not constitute an implemented transition.

## 8. Produce and download a video

### RF-RN-01 — Produce dialog

Produce is a command in the active project toolbar. It opens a compact dialog over the editor, not another application screen. The dialog identifies the project by its name and exposes exactly the following required production settings:

| Setting | Supported values | Default |
|---|---|---|
| Output filename | User-editable filename ending in .mp4 (append extension if absent) | Project name + .mp4 |
| Resolution | 1280×720 | 1280×720 |
| Frame rate | 24, 25, 30 fps | 30 fps |
| Encoding quality | Draft, Balanced, High quality | Balanced |

The format is MP4 with H.264 video, yuv420p pixel format and AAC audio when the composition has audible content. No other resolution, frame rate, codec, aspect ratio or advanced encoder setting is required. Quality presets must change actual encoder quality settings; at the same resolution and frame rate, Draft favors speed and smaller files, Balanced is intermediate, and High quality favors fidelity. The implementation chooses encoder settings; the user does not configure a codec, bitrate or command line.

The Produce button validates the selected settings and project content. Save pending composition changes before submission, or require the user to save them through a clear contextual action. Each accepted production captures one immutable saved revision and its chosen export settings. Later edits cannot change that production. The dialog closes after successful submission and the production side panel shows the accepted work. The application must not block the editor while encoding.

### RF-RN-02 — Production side panel

The production side panel belongs to the active editor. It lists that project's pending, running, completed, failed and canceled productions, showing human-readable filename, submission time, settings, current progress or state, and actionable errors. The user can collapse the panel and continue editing, reopen it to inspect progress, cancel queued or running work, download completed MP4 files and submit a new production after a failure. No separate Productions page is permitted. Progress must reflect the work being done; an indeterminate state is acceptable when meaningful numeric progress cannot be measured. Completed results and their history remain available after reopening the project or restarting the application.

### RF-RN-03 — Actual encoded result

Produce a genuinely decodable MP4, not a copied source or preview recording that omits required composition features. Output dimensions are exactly 1280×720 and output frame rate is the selected constant 24, 25 or 30 fps. The export uses the saved composition's timing in seconds; changing export frame rate resamples picture timing without changing intended playback speed, audio timing or clip durations. Output duration is within one output frame of the latest clip end. Audio/video timing drift remains within 100 ms. Export includes spatial placement, crops, rotation, opacity, text, fades, effect stacks, transitions, track order, visibility, mutes, audio detachment, speed and gain envelopes as defined above. Only selection decorations and other editing aids are omitted. The user can download the resulting file with the requested filename. Output filenames do not serve as storage identities; two productions with the same name must not overwrite each other's artifacts.

### RF-RN-04 — Durable production and cancellation

An accepted production immediately returns a stable logical job ID and initial state. Jobs progress from queued to processing and finally to succeeded, failed or canceled. A terminal state does not return to a nonterminal state. Job status exposes attempts, captured revision, settings, terminal diagnostic or output reference. A successful job is committed only after a complete decodable artifact has been finalized in durable storage. Partial or abandoned outputs cannot be presented as successful. Acknowledged cancellation is terminal and exposes no completed output; canceling an already terminal job is rejected without mutation. If success and cancellation race, precisely one commits. A failed job leaves earlier successful productions intact.

For machine-callable submissions, a caller-provided Idempotency-Key of 1–128 printable ASCII characters is supported. Within the account and submission operation, the same key and equivalent request return the same logical job for at least 24 hours, including after restart; a changed request under the same key returns conflict. JSON object ordering and whitespace do not distinguish requests; changes to actual values do. A different key may intentionally produce a new output. A worker retry is an attempt of the original logical job, not a new job. A new explicit production after terminal failure may use a new job identity.

## 9. Portable projects and reuse

### RF-PT-01 — Portable project export and import

Portable projects are editable project packages, distinct from produced MP4 videos. Export is an editor toolbar command opening a popup dialog. Import is an action in the personal project library opening a local file selection dialog. There is no Portable projects tab, file management page or separate package library.

A portable project is a single downloadable package containing the complete saved composition and all source bytes it needs. Include the project settings, track states and ordering, clip timing, transforms, captions, font selections, effects and their order, transitions, audio envelope data, media references and original source bytes. The package does not contain passwords, session credentials, other projects or unrelated media. Built-in fonts and effects are available locally in every installation. The internal package encoding is free; it must include a format version and enough information to import the package without access to the originating database or filesystem.

Import a package into a fresh account or installation and create a new independent editable project with correct remapped source references. The resulting project opens in the normal editor and can be played, modified and produced. Importing a package must not overwrite an existing project merely because its name or source IDs match. Invalid, corrupt, unsupported or over-quota packages are rejected with an understandable error, without leaving a partial project or accepted source records. Validate embedded media under §10. Package extraction must not allow archive entries to escape the intended storage area or execute content. The source quota counts committed imported source bytes. Package generation and import must avoid unnecessary duplication of decoded media in memory.

### RF-PT-02 — Reusable project templates

The user may save a completed composition as a named reusable template using an action in the editor. A template captures the saved composition and its source references. When creating a project, the user can start from a saved template or a blank project. Starting from a template creates a new independent editable project; later changes to it do not change the template or earlier projects. The user can rename or remove a template through its selection context. Templates are personal creative starting points, not parameterized execution graphs; there are no variable bindings, publish/enable states, automated rendering or template version administration screens.

## 10. Supported domain and evaluation environment

This benchmark deliberately limits media sizes, timeline length, resolution and frame rate. Do not increase these limits at the expense of responsiveness or available memory. The following is the mandatory support envelope, not a list of optional enhancements.

| Property | Required domain |
|---|---|
| Browser | Current desktop Chromium, 1440×900 viewport, pointer and keyboard |
| Source video | Decodable MP4/H.264, constant 24, 25 or 30 fps, 640×360 or 1280×720, 2–30 seconds, with or without AAC audio |
| Source images | Decodable PNG or JPEG, 640×360 or 1280×720 |
| Source audio | Decodable WAV (16-bit or 24-bit PCM), MP3 or MP4/M4A (AAC), mono/stereo at 44.1 or 48 kHz, 2–60 seconds |
| File size | Up to 50 MiB per individual source file |
| Project scale | At most 20 distinct sources, 1–5 tracks, up to 100 clips, nonempty produced composition of 2–60 seconds |
| Project canvas | 1280×720, 24/25/30 fps |
| Production | 1280×720, 24/25/30 fps CFR, H.264/yuv420p MP4, AAC when audio is present; Draft/Balanced/High quality |
| Accounts | At least two independently registered accounts; five concurrent logged-in sessions supported |
| Source quota | 300 MiB of committed original source bytes per account |
| Production capacity | Up to 20 queued/processing jobs per account; at most three simultaneously processing jobs installation-wide |
| Reference machine | Linux x86-64, 4 vCPU, 8 GiB RAM, 10 GiB free disk including generated fixtures |
| Runtime network | Browser to app; no public-internet dependency |

No mandatory 1080p, 4K, portrait, square, 50 fps or 60 fps support. An entirely empty project may be saved; the minimum duration applies to production. Reference media are deterministically generated, license-free fixtures with recognizable timecodes, colors, motion, imagery and reference audio tones. The evaluator may vary media content, names, positions, timing, effect parameters and account IDs within this domain. No hard-coded fixture behavior is allowed.

Source frame rate and project frame rate may differ. Map source time to decoded frames according to their timestamps, and output time to the project timeline in seconds. When producing at a different output frame rate, sample the same time-based composition; do not reinterpret project frame indices as output frame indices. For a project with N frames at F fps the composition duration is N/F seconds. Use the nearest valid output frame count to represent that duration. All timeline edits operate on the selected project frame grid. Invalid fractional or out-of-bounds frame submissions must not be silently accepted as valid.

The stored-source quota counts successfully committed original bytes, not temporary uploads, thumbnails or rendered outputs. Reject a new upload causing a strictly larger total than 300 MiB before commit. Enforce the clip, track and source limits on committed edits and imports. A production submission above the 20 in-flight quota is rejected; accepted jobs beyond available processing capacity remain durably queued. The global encoding concurrency cap is three, and fewer concurrent encodes are permitted where necessary to stay within the machine resource budget. Editing, thumbnailing and production must remain usable on the reference machine; no unbounded accumulation of decoded frame buffers is acceptable.

## 11. Technical correctness, persistence and security

These requirements support the creative experience; they do not require corresponding administration screens.

### RF-OP-01 — Durable state

Account records, sessions that remain valid, uploaded sources, saved projects and retained revisions, templates, queued productions, production history, idempotency records and successful outputs survive orderly restart. A successful operation's committed business effect is durable before its response is returned. Rejected operations do not partially mutate the composition or consume quota. Project revisions, media bytes and production input snapshots are immutable. Resource IDs are stable opaque strings, not filenames or permission tokens. Persist timestamps as UTC instants. Destruction of the underlying storage volume and geographically replicated backups are out of scope.

### RF-OP-02 — Interrupted production recovery

If a render worker or application process terminates unexpectedly while processing, use the original durable job and input snapshot when resuming or retrying. With valid input, adequate resources and one controlled crash followed by a healthy worker, the job must eventually succeed within three total processing attempts. Permanent input failure or exhausted attempts must produce an honest terminal error. A worker restart cannot create duplicate logical jobs or expose abandoned artifacts. Recover accepted queued jobs after restart. No specific queue framework or deployment topology is required.

### RF-OP-03 — Account privacy and safe input

Every operation resolving a private resource checks the authenticated account's ownership, including thumbnail, waveform, preview, original source, portable package and completed output retrieval. Reject cross-account IDs without exposing another user's metadata, media bytes, revision contents or job status. No session token, password, password verifier or sensitive internal path may appear in ordinary resource responses, diagnostics or exported project packages. Use independently generated salts of at least 16 bytes and a password derivation at least equivalent to Argon2id (19 MiB, two passes), scrypt (N=16384, r=8) or PBKDF2-HMAC-SHA256 (210,000 iterations). User input, including caption text, filenames, package entries and effect parameters, must be treated as data, never executed as arbitrary code, HTML or shell commands.

### RF-OP-04 — Errors and diagnostics

User-visible errors distinguish invalid media or editing input, authentication, forbidden access, quota, cancellation and transient/permanent rendering failures. Show errors in their relevant context rather than requiring a separate logs or administration page. Production diagnostics include stable correlation ID, timestamp, attempt and redacted error description. For documented HTTP operations, return JSON errors containing at least string fields `code`, `message` and `correlationId`. Use 400/422 for malformed or invalid input, 401 for absent/invalid login, 403 or non-disclosing 404 for forbidden resources, 409 for revision/idempotency conflicts, 413 or 422 for oversized inputs, 429 for quota and 503 for temporarily unavailable processing. Error responses must not leak raw renderer stderr, secrets, filesystem paths or another user's information.

### RF-OP-05 — Performance and startup

On the reference machine, a 20-second 720p project of at most six clips, using valid fixtures and Balanced quality at 30 fps, must produce a decodable MP4 within 240 seconds of submission when at most one other render is processing. Readiness after an orderly restart must return within 60 seconds. Preview and timeline interactions must respond to editing input while background production is ongoing. The evaluator may use reduced preview quality internally; the final output must retain all required editing semantics. The implementation may use native media tools, hardware-independent encoders, workers, caching, reduced-resolution previews or other open-source mechanisms. No specific renderer architecture is prescribed.

## 12. Acceptance criteria and benchmark delivery

### 12.1 Primary end-to-end journeys

The evaluator must be able to perform these journeys through the actual browser UI, with no organization setup or developer intervention:

1. Register, sign in, create a personal project and enter the editor. Return to the library, find, rename, duplicate and reopen the project.
2. Upload several videos, an image and audio; drag them to tracks; reposition and trim clips using the pointer; scrub to an interior frame and cut; align clip edges using snapping; lock, mute, hide, reorder and resize tracks; zoom and fit the composition. Confirm real playback and undo/redo.
3. Select a video, image and caption in turn; drag and resize on the preview; edit matching inspector properties; insert a caption at the playhead and import SRT captions; add and configure effects and transitions through contextual editing tools.
4. Detach video audio, edit it independently, add and manipulate clip/track volume points, adjust fades and verify the mix. Save, reload and verify the complete composition is retained.
5. Produce at a supported frame rate and quality, continue working while the production runs, monitor it through the side panel and download the actual MP4. Exercise cancellation, invalid input, repeat submission, restart recovery and account isolation.
6. Save a reusable project template and create an independent project from it. Export a portable package through the dialog, import it into a fresh account/installation, reopen the complete project and produce it without the original storage.

All specified controls must be functional. The evaluator may separately exercise each required effect, transition, object type, frame rate, quality preset and editing operation using valid fixtures. An accessible keyboard alternative does not excuse absence of a mandatory pointer interaction. A screen with the correct labels but no meaningful manipulation fails.

### 12.2 Decoded media tolerances

Decoded output, not encoder byte identity, is the authority. These tolerances are the published evaluation criteria; no stricter undisclosed pixel, typography, encoder or timing requirements are permitted.

- **Timing:** requested starts, ends, trims and transition boundaries are within one output frame of intended time. Duration is within one output frame; A/V drift within 100 ms. Compare recognizable interior frames away from ordinary cut boundaries where appropriate.
- **Geometry and composition:** for fixture regions unaffected by effects or overlapping elements, decoded RGB mean absolute error is at most 25 per channel relative to expected source color after transforms. In default black uncovered regions, mean luminance is at most 20. Positions, clipping, scaling and layering must visibly match the composition; handles and editor overlays are absent.
- **Captions:** requested text, line breaks, font style, approximate size, chosen location, background and dominant text color are visibly reproduced in the requested interval. Exact rasterization, kerning and antialiasing are not graded. Preview and export use the same selected font family and appearance settings.
- **Effects:** on representative fixture regions, adjustment direction and approximate magnitude agree with the selected values; grayscale removes chroma, blur reduces fine detail, sharpen enhances edges, pixelate creates visible blocks and chroma key reveals the lower layer. Test multiple effects to confirm stack order and removal. No exact unspecified filter kernel or codec byte sequence is required.
- **Transitions:** samples near the beginning, middle and end show the specified visual progression and direction during the selected interval. Adjacent frames outside the window are unaffected. Transitions do not change output duration. Fade-through and dip reach the requested color around the midpoint.
- **Audio:** a muted reference-tone segment is at least 35 dB quieter than its equivalent unmuted export. A gain of 50% reduces level by 6 dB ±3 dB. Linear fades and volume-envelope segments produce their expected amplitude trend and approximate gain at interior sample windows. Detached audio remains audible exactly once until explicitly muted or removed.
- **Export validity:** an independent decoder verifies 1280×720, H.264, yuv420p and the selected constant frame rate. The MP4 decodes without fatal errors and includes decodable AAC when audible sources are scheduled. Quality presets use distinct encoding settings as documented, not three labels for identical configuration.

### 12.3 Required callable operations and delivery

Deliver a runnable repository/deployment unit, dependency configuration, local setup guide and one documented start command. The service must run without hosted dependencies at evaluation time. Document the application origin and machine-callable readiness endpoint.

Provide an `OPERATIONS.md` or equally explicit local guide. Document browser procedures for the primary journeys and access to media metadata, project saves, template reuse and portable import/export. Readiness, render submission, render status and completed artifact download must have machine-callable HTTP interfaces. Document their actual paths, methods, authentication, request fields and response fields; include project/revision identity, output filename, frame rate, resolution, quality, idempotency key, job identity, state, attempts, diagnostics and artifact reference as applicable. Document how to obtain the stable project revision ID and source digest without reverse-engineering SQLite. Cancellation must be independently testable through the browser or a documented callable operation. Internal APIs, database schemas and queue layout are not prescribed.

The same frozen specification is delivered to both agents. No product clarifications, incremental requirements, failure hints or architecture prescriptions are provided after issuance. Agents may inspect their own code, run checks and use open-source dependencies. Their authored tests are not required deliverables and do not replace independent acceptance. The evaluator controls fixtures, browser interactions, accounts and process restarts and may vary compliant inputs without adding product obligations. A separate evaluator matrix must be updated to match this version before the benchmark is frozen.
``````````
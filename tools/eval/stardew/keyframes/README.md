# Stardew keyframe probe fixtures

Small 800x500 JPEG frames captured from a real Stardew Valley 1.6.15 / SMAPI 4.5.2 window
while the local fixture action `till_soil` ran on save `GameBuddyFixtureStable2_453048112`
(`node tools/live-action.mjs --action till_soil --save-name GameBuddyFixtureStable2_453048112 --window-mode visible`).

- `farmhouse-interior.jpg`: the FarmHouse room at the start of the action.
- `farm-exterior.jpg`: the outdoor farm later in the same action.

Captured with `PrintWindow(..., 2)` (PW_RENDERFULLCONTENT); the plain `PrintWindow(..., 0)` path returned a black frame.

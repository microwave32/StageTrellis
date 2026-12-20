# StageTrellis 0.8.0 hardware rehearsal

Record the installer SHA-256, computer and OS, ATEM model and firmware, video format, capture device, camera models, and the date. Use a rehearsal output isolated from the public stream. Back up the switcher and export the show first. Keep physical controls available throughout.

The checkpoints below are pending physical verification. Mark each row only after observing the result on the target equipment. Use **N/A** for unavailable features and record the reason.

| Check | Expected result | Observation |
| --- | --- | --- |
| Connect and restart | Health identifies the intended switcher. Program and Preview match the hardware after restart. | |
| Live diagnostics | Compare the protocol number and model in Health with the support file. Enter the firmware version verified on the device. Check that the file records it separately. Confirm capture counts update with the multiview in a pop-out, then disappear when capture stops. Reconnect and verify the firmware field clears. | |
| Manual connections | Export a rehearsal show with automatic connection disabled. Import it while connected. Check the previous connection closes, no automatic reconnect starts, and the previous switcher remains unchanged. Verify the address and use Connect now. Check Program and Preview before restoring any macros. | |
| Capture | The selected multiview shows moving video. Note the frame rate and dropped frames after ten minutes. | |
| HDMI mapping | Start with Monitor only. Match Program side and source positions to the image. With tile clicks set to Preview, select each numbered input and compare with the hardware. Check that the status row and upper windows leave Preview unchanged. Use Monitor only for custom layouts. | |
| Routing | Rehearse each input with CUT and AUTO. Check the image on a separate monitor and compare every tally with the switcher. | |
| Source Undo | Select a different Program input, then Undo and immediately change Preview during the return transition. Confirm the latest Preview remains selected. Repeat with Undo alone and verify both previous buses return. | |
| Keyboard | Open Keys and compare the displayed bindings with the printed sheet. Test each available Preview input. Rehearse Auto and Cut off air. Verify Lock blocks shortcut switching, then check Enter and Space on a focused control. | |
| Additional monitors | Open a pop-out from the main desktop and select another display. Check placement, save the layout, then restart with that monitor disconnected and check the panel is still reachable. | |
| Safety | Lock the panel. Check mouse, shortcuts and a pop-out. Unlock, cancel a macro confirmation and verify the hardware state has not changed. | |
| Interrupted cue | Prepare a rehearsal cue with a known off-air network camera preset, a 15-second delay and a different Program input. Start it with Next. During the delay choose Lock & cancel cue. Check the output and camera, then unlock before the delay expires. Wait past 15 seconds. Program, Preview, keys and audio should remain unchanged. The camera can finish its previously issued move. Confirm the interruption is in Recent cues and Next still points to the same item. | |
| Interrupted USB move | With a clear path, start a slow off-air USB preset recall. Lock midway. Observe the position after the last issued step settles. Unlock and verify no further movement until a new command. | |
| USB PTZ | Move slowly, release and confirm movement stops. Test zoom and recall a known preset. Compare image settings with the device controls. | |
| Network PTZ | Verify the selected driver and address. With room to move, check directions, stop, home and a known preset. Confirm actual movement and iris response on video. | |
| Audio levels | With speakers muted, feed a known low-level signal into one side at a time. Compare stereo activity, peak, master level and clip indication to ATEM Software Control. Record any offset. | |
| Fairlight | Test a stereo pair and split mono sources. Change one fader by 3 dB and verify only that source changes. Confirm mute, AFV restore, monitor solo and master gain independently. | |
| Mix recall | Export and reimport a labeled mix. Check channel identities, fader levels and modes. Recall through a scene and test Undo. | |
| Still and title | Use an unused media slot and an off-air key. Verify the image, transparency, fill, key, position and removal on the rehearsal output. | |
| Recovery | Interrupt the app network connection while the switcher remains powered. Confirm stale indicators clear. Reconnect and verify current state before touching a control. Repeat with the capture device. | |
| Reconnect during a cue | Repeat the delayed off-air cue. Disconnect the switcher from the control network after the preset command, then reconnect to the same switcher. Verify the app observed the disconnect, Recent cues reports an interruption, Next still selects the same cue and Undo is unavailable. Wait past the original delay and check the output on an independent monitor. | |
| Remote roles | Use separate browser profiles for named controller, camera and guest accounts over HTTPS. Verify the guest sees the correct ATEM tally and meters without controls or video. Confirm the camera operator can move only the intended network camera and recall its preset. Check that the director can switch. Match each action to its account under Settings > Health. | |
| Tablet handover | In shared-link mode, close old tabs and open a guest link on a device previously used by a controller. Check for READ ONLY and no controls. Confirm the key disappears from the address bar. | |
| Interrupted camera move | Off air, keep a hardware stop within reach and clear the area. Use low speed, release the joystick, and immediately start another movement. Confirm the new move continues. Test switching apps during zoom. With the host still connected to the camera, disconnect only the tablet during a slow move. Verify the host stops the move after about one second and reconnecting does not resume it. | |
| Output | Use a private test destination and spare recording media. Compare stream, record, elapsed time, bitrate and capacity with the hardware. Stop both and check playback. | |

If a result differs, record the exact steps, expected and observed output, and time. Export Health diagnostics and review them for private information before sharing. Restore the backed-up configuration and verify the physical output before reconnecting the public stream.

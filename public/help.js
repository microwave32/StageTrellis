'use strict';
(function () {
  const Hub = window.Hub, h = Hub.h;
  const topics = [
    ['Close or recover the desktop', 'During an active stream, recording, transition or macro, closing the desktop or using system Quit asks you to confirm. Choose Keep open to stay at the desk. If the control window crashes, choose Reopen desk. Check Program, Preview, camera positions and audio before resuming. On Mac, closing the window keeps the app running. Click the Dock icon to reopen it.'],
    ['Make room for the picture', 'Use the sidebar button next to the workspace selector to hide or restore labels. On narrow screens, open Panels to choose a view. Escape closes the menu. Reset layout restores the Operator workspace and expanded navigation.'],
    ['Read the transition meter', 'The meter in the Switcher header follows the virtual transition or the position reported by the ATEM. Taking means a transition is active without a reported position. Check Program on the output monitor before the next cue. A circle marks Program and a triangle marks Preview.'],
    ['Monitor from a phone or tablet', 'Use the LAN launcher on the host. With password access, open its HTTPS address and sign in with your assigned account. A guest sees ATEM tally, master levels, key count, recording and streaming status. Video and virtual switching stay on the host. Use separate browser profiles for different roles.'],
    ['Operator accounts and history', 'A controller can change the show. A camera operator can move configured network cameras, return home and recall positions. Use a separate named account per operator to identify changes. In Health, check Signed in as and refresh the recent control history. Local desk and Shared link identify how someone connected.', 'health'],
    ['HDMI multiview controls', 'Choose the Multiview workspace for transition keys under the picture. Match the Program side and the numbered input positions to your 16:9 feed. Select four inputs above a status row or eight in two rows. Use Monitor only for custom layouts. Check the mapping in Preview before going live. A circle marks Program and a triangle marks Preview.', 'multiview'],
    ['Interrupt a cue', 'During a scene or rundown cue, use Lock & cancel cue at the top of Settings. Closing Settings alone lets the cue continue. Check the live output, audio and camera positions before unlocking. Commands already sent to hardware can still finish. Unlocking does not resume a cancelled cue.'],
    ['First rehearsal', 'Open Guided setup. Connect the ATEM, select a capture device for multiview, then assign cameras to inputs. Check the source names against your actual wiring before taking anything live.', 'setup'],
    ['Blank multiview or missing cameras', 'Close other apps using the capture card. Refresh the device list and allow camera access. Choose the ATEM multiview output for hardware monitoring or use the camera grid for individual feeds. Keep the capture card out of the camera list.', 'multiview'],
    ['Program, Preview and tally', 'Program is live. Choose the next input on Preview and check its framing. CUT switches immediately. AUTO uses the selected transition. Selecting an input directly on Program changes the live output immediately. Check the input assignments if a camera shows the wrong tally.', 'cameras'],
    ['Lock and keyboard shortcuts', 'Use Lock before stepping away. Unlock in the main window to resume. The shortcut map lets you rebind keys and print a reference sheet. Rehearse changes with the output disconnected. A local lock cannot stop an operator at a physical switcher.'],
    ['Camera movement and VISCA', 'Choose Camera control and select a camera. Verify its PTZ driver, address and port. Start at low speed and release to stop. Recall a preset off air first. A command sent over UDP does not guarantee movement.', 'cameras'],
    ['Match color, exposure and focus', 'Frame the same neutral gray card at the center of both feeds under the show lighting. Compare them using Match Cameras. Adjust exposure first, then white balance. Load a saved look, check the values and apply it. USB controls depend on the device. VISCA positions can differ between models.'],
    ['Audio and monitoring', 'Check the input and master meters with a rehearsal signal. ON keeps a source in the mix. Audio follows video (AFV) ties it to switching. Confirm the final audio at the output, especially after recalling a mix.'],
    ['Titles, stills and keys', 'Build a lower third and check the preview. Choose a free still slot before uploading. Check the fill and key sources before putting a downstream key (DSK) on air. Replacing a slot already in use can change the live picture.', 'stills'],
    ['Scenes and rundown', 'Create a scene for each repeatable setup. Add scenes to the rundown in show order and check the targets before running a cue. Verify Program and Preview after every take. Undo cannot reverse what viewers have already seen.', 'rundown'],
    ['Macros and transitions', 'Rehearse each macro before the show. A macro can change multiple outputs at once. Check the transition style and rate before AUTO. Fade to black (FTB) affects Program.'],
    ['Save and restore a show', 'Export a show before changing the setup. Stills are included. With an ATEM connected, select Include ATEM macros to copy the occupied slots. Import during rehearsal, then check devices and camera assignments. To write macros, choose the trusted file, connect the same switcher model, select Restore ATEM macros and review the occupied slots before confirming.', 'showfiles'],
    ['Lost connection', 'Check the power, network cable and switcher address. Watch Health while the app retries. A lost ATEM connection cancels pending cue steps and clears Undo. Commands already sent may finish. Verify Program, Preview, keys and audio on the switcher before running the cue again.', 'health']
  ];
  const notes = {
    '0.8.1': [
      'LAN passwords need at least 12 characters. LAN mode does not start with a shorter one. Refused sign-ins appear in the activity log.',
      'Fade to Black clears once, even when Cut or Auto is pressed twice.',
      'Scenes saved with Stinger selected can be recalled. Choose Stinger itself in ATEM Software Control.',
      'New cameras never take over the presets of a removed camera. If you removed and added a camera again, save its presets again.',
      'Camera settings keep changes made on another device, and settings pages keep your place and your typing.',
      'Send to ATEM asks before replacing the picture on Media Player 1.',
      'Pop-out windows share one connection, so opening many no longer freezes the controls.'
    ],
    '0.8.0': [
      'Choose Multiview for a large HDMI picture with the transition controls below it. Map four or eight inputs and check Preview before the show.',
      'Use named LAN accounts and a read-only ATEM monitor for a second operator.',
      'New shortcut profiles use Space for Auto and Enter for Cut. Check Keys to see or swap your current bindings.',
      'Build a rundown with scenes, camera presets, audio mixes and titles.',
      'Save camera looks and compare gray cards across feeds.',
      'Review connection health and export feedback with diagnostics.'
    ]
  };
  let draft = '';
  Hub.renderHelp = () => {
    const search = h('input', { type:'search', placeholder:'Search the operator manual', 'aria-label':'Search the operator manual' });
    const results = h('div', {class:'manual-results'});
    const count = h('span', {class:'hint', role:'status'});
    function filter() {
      const query = search.value.trim().toLowerCase();
      const matches = topics.filter(t => query.split(/\s+/).every(word => t.slice(0,2).join(' ').toLowerCase().includes(word)));
      count.textContent = matches.length ? matches.length + (matches.length === 1 ? ' topic' : ' topics') : 'No matches. Try camera, audio or tally.';
      results.replaceChildren(...matches.map(([title, body, tab]) =>
        h('details', { open: !!query }, h('summary', null, title), h('p', null, body),
          tab && h('button', {type:'button',class:'btn small',onclick:()=>Hub.openSettings(tab)}, 'Open ' + ({showfiles:'show files',setup:'guided setup'}[tab] || tab)))));
    }
    search.addEventListener('input',filter);
    filter();
    const message = h('textarea', {rows:4, maxlength:4000, 'aria-label':'Feedback', placeholder:'What happened? What did you expect? Leave out passwords and access links.'});
    message.value = draft;
    message.addEventListener('input',()=>{draft=message.value;});
    const status = h('p',{role:'status'});
    return [h('section',{class:'operator-help'},
      h('h3',null,'Operator manual'),
      h('a',{class:'btn small',href:'/guide/',target:'_blank',rel:'noopener noreferrer'},'Video lessons and printable checklist ↗'),
      h('details',null,h('summary',null,'What’s new'),Object.entries(notes).map(([version, items])=>
        h('section',null,h('h4',null,'StageTrellis ' + version),h('ul',null,items.map(item=>h('li',null,item)))))),
      h('details',null,h('summary',null,'Feedback with diagnostics'),
        h('p',null,'The file includes your message, settings, device names and recent activity. Review it before sharing. Nothing is sent automatically.'),
        message,h('button',{class:'btn small accent',type:'button',onclick:async()=>{
          if (!message.value.trim()) { status.textContent='Enter a message first.'; message.focus(); return; }
          status.textContent='Collecting diagnostics…';
          await Hub.downloadSupport(message.value.trim());
          status.textContent='Download requested. Review the JSON file before sharing.';
        }},'Download feedback'),status),
      search,count,results)];
  };
})();

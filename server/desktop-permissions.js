'use strict';

// The main desk chooses a monitor for each pop-out. Panels can still use
// camera previews and full screen without access to the monitor list.
function attachPermissions(session, origin, main) {
  const local = url => typeof url === 'string' && (url === origin || url.startsWith(origin + '/'));
  const desk = url => url === origin || url === origin + '/';
  function allowed(contents, permission, details) {
    if (!contents || contents.isDestroyed() || !details?.isMainFrame) return false;
    const url = contents.getURL();
    if (!local(url) || !local(details.requestingUrl)) return false;
    if (permission === 'window-management')
      return contents === main()?.webContents && desk(url) && desk(details.requestingUrl);
    return ['media', 'fullscreen', 'display-capture'].includes(permission);
  }
  session.setPermissionCheckHandler((contents, permission, requestingOrigin, details) =>
    local(requestingOrigin) && allowed(contents,permission,details));
  session.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(allowed(contents,permission,details)));
}

module.exports = { attachPermissions };

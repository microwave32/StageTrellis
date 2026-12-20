'use strict';
const { releaseSettings } = require('../server/updates');
const manifest = require('../package.json');

function configuration(env) {
  const release = releaseSettings(env.STAGETRELLIS_UPDATE_URL,env.STAGETRELLIS_PUBLISHER);
  if (!env.CSC_LINK && !env.WIN_CSC_LINK) throw Error('Supply the Windows signing certificate through CSC_LINK or WIN_CSC_LINK.');
  return {
    ...manifest.build,
    directories:{output:'release-signed'},
    forceCodeSigning:true,
    extraMetadata:{stageRelease:release},
    publish:[{provider:'generic',url:release.url}],
    win:{...manifest.build.win, verifyUpdateCodeSignature:true, signtoolOptions:{publisherName:release.publisher}}
  };
}
async function buildSigned() {
  const config=configuration(process.env);
  const {build,Platform}=require('electron-builder');
  await build({targets:Platform.WINDOWS.createTarget('nsis'),config,publish:'never'});
}
if (require.main===module) buildSigned().catch(err=>{console.error(err.message);process.exitCode=1;});
module.exports={configuration};

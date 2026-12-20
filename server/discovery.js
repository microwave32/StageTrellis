'use strict';
const {isIPv4} = require('node:net');
const {isValidIPv4} = require('./settings');

function usable(ip) {
  return typeof ip==='string' && isIPv4(ip) && isValidIPv4(ip) && !ip.startsWith('127.');
}

function discover(Bonjour=require('bonjour-service'),duration=3500) {
  return new Promise((resolve,reject)=>{
    const devices=new Map();
    let client,browser,timer,done=false;
    const finish=err=>{
      if (done) return;
      done=true;
      clearTimeout(timer);
      browser?.stop();
      client?.destroy();
      if (err) reject(Error('Bonjour discovery unavailable. Enter the switcher IP manually.'));
      else resolve([...devices.values()]);
    };
    try {
      client=new Bonjour({},finish);
      client.server.mdns.on('error',finish);
      browser=client.find({type:'blackmagic',protocol:'tcp'},service=>{
        if (service?.txt?.class!=='AtemSwitcher' || !Array.isArray(service.addresses)) return;
        for (const ip of service.addresses) {
          if (devices.size<32 && usable(ip))
            devices.set(ip,{ip,name:String(service.name||'ATEM').slice(0,80)});
        }
      });
      timer=setTimeout(()=>finish(),duration);
    } catch(err) {finish(err);}
  });
}

// Use an independent, short-lived connection so a mistyped address cannot take down the desk.
async function probe(ip,AtemClass=require('atem-connection').Atem,timeout=6000) {
  if (!usable(ip)) throw Error('Enter the switcher IPv4 address, for example 192.168.10.240.');
  const client=new AtemClass({disableExitHandlers:true});
  let timer;
  try {
    return await new Promise((resolve,reject)=>{
      const fail=()=>reject(Error('No ATEM response at '+ip+'. Check power, network and IP address.'));
      timer=setTimeout(fail,timeout);
      client.on('error',fail);
      client.on('connected',()=>{
        if (!client.state?.video?.mixEffects?.[0]) return fail();
        resolve({ip,model:client.state.info?.productIdentifier || 'ATEM'});
      });
      Promise.resolve(client.connect(ip)).catch(fail);
    });
  } finally {
    clearTimeout(timer);
    if (client.destroy) await client.destroy();
    else await client.disconnect();
  }
}
module.exports={discover,probe};

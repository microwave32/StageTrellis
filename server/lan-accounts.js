'use strict';

// The LAN launcher supplies credentials. None belong to the show or the cameras.
const roles=['controller','camera','guest'];
function checkLength(key,password) {
  if (password.length<12) throw Error(key+' must have at least 12 characters.');
}
function lanAccounts(opts,env) {
  const users=new Map();
  for (const role of roles) {
    const key='STAGETRELLIS_'+role.toUpperCase()+'_PASSWORD';
    const password=opts[role+'Password'] || env[key];
    if (!password) continue;
    checkLength(key,password);
    users.set(role,{role,password});
  }
  if (env.STAGETRELLIS_OPERATORS===undefined) return users;
  for (const part of env.STAGETRELLIS_OPERATORS.split(',')) {
    const match=/^([a-z][a-z0-9_]{0,31})=(controller|camera|guest)$/.exec(part.trim());
    if (!match) throw Error('Check STAGETRELLIS_OPERATORS. Use name=role pairs separated by commas.');
    const [,name,role]=match;
    if (roles.includes(name) || users.has(name)) throw Error('Duplicate or reserved StageTrellis operator name.');
    const key='STAGETRELLIS_PASSWORD_'+name.toUpperCase();
    const password=env[key];
    if (!password?.trim()) throw Error('Configure '+key+' before starting LAN access.');
    checkLength(key,password);
    users.set(name,{role,password});
  }
  return users;
}

function readAudit(text) {
  const rows=[];
  // Keep earlier complete entries if shutdown interrupted a write.
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    try {
      const {time,role,operator,action}=JSON.parse(line);
      if (!Number.isFinite(time) || !Number.isFinite(new Date(time).getTime()) ||
          !roles.includes(role) || typeof action!=='string') continue;
      const row={time,role,action:action.slice(0,100)};
      if (typeof operator==='string' && /^(?:[a-z][a-z0-9_]{0,31}|Local desk|Shared link)$/.test(operator))
        row.operator=operator;
      rows.push(row);
    } catch { /* Ignore just the incomplete line. */ }
  }
  return rows.slice(-500);
}
module.exports={lanAccounts,readAudit};

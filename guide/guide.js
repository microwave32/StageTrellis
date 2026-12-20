'use strict';
const search=document.querySelector('#search');
const topics=[...document.querySelectorAll('#topics details')];
function filter(){
  const words=search.value.toLowerCase().trim().split(/\s+/);
  let found=0;
  for (const topic of topics) {
    topic.hidden=!words.every(word=>topic.textContent.toLowerCase().includes(word));
    topic.open=words[0] ? !topic.hidden : topic===topics[0];
    if(!topic.hidden)found++;
  }
  document.querySelector('#count').textContent=found ? found+(found===1?' topic':' topics') : 'No matches. Try a shorter search.';
}
search.addEventListener('input',filter);
filter();
const checks=[...document.querySelectorAll('.checks input')];
function progress(){
  const total=checks.filter(el=>el.checked).length;
  document.querySelector('#progress').textContent=total+' of '+checks.length+' checked';
}
for(const check of checks) check.addEventListener('change',progress);
document.querySelector('#reset').onclick=()=>{for(const check of checks)check.checked=false;progress();};
document.querySelector('#print').onclick=()=>window.print();
progress();
for(const video of document.querySelectorAll('video'))video.addEventListener('play',()=>{
  for(const other of document.querySelectorAll('video'))if(other!==video)other.pause();
});

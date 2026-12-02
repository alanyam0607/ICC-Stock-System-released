import{c as o}from"./index-j8pCHWSp.js";/**
 * @license lucide-react v0.475.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const l=[["path",{d:"M10 12v-1",key:"v7bkov"}],["path",{d:"M10 18v-2",key:"1cjy8d"}],["path",{d:"M10 7V6",key:"dljcrl"}],["path",{d:"M14 2v4a2 2 0 0 0 2 2h4",key:"tnqrlb"}],["path",{d:"M15.5 22H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v16a2 2 0 0 0 .274 1.01",key:"gkbcor"}],["circle",{cx:"10",cy:"20",r:"2",key:"1xzdoj"}]],n=o("FileArchive",l);function s(e,r){return e.replace(/[\\/\u0000-\u001f\u007f:*?"<>|]/g,"_").replace(/^\.+|\.+$/g,"").trim()||r}function u(e,r){let t=e,a=2;for(;r.has(t.toLocaleLowerCase());){const c=e.lastIndexOf(".");t=c>0?`${e.slice(0,c)} (${a++})${e.slice(c)}`:`${e} (${a++})`}return r.add(t.toLocaleLowerCase()),t}function d(e,r){try{if(!e.trim())return null;const t=new URL(e,r);return["https:","http:"].includes(t.protocol)&&!t.username&&!t.password?t:null}catch{return null}}export{n as F,d as e,s,u};

import {
  LEGACY_PUBLIC_THEME_KEY,
  SYSTEM_DARK_QUERY,
  THEME_COOKIE,
  themeCookie,
} from "./preference";

/*
 * The two inline scripts that run before the first paint. The server already renders a stored
 * light or dark choice; the scripts add what it cannot know (the OS scheme, and a choice the public
 * pages kept in `localStorage`), and they settle the same way whatever the server drew.
 */

/**
 * In `<head>`: imports the old public choice once (only while no cookie holds one), then sets the
 * `.dark` class of `<html>`, which the critical styles key on.
 */
export function headThemeScript(): string {
  const cookie = JSON.stringify(THEME_COOKIE);
  const legacy = JSON.stringify(LEGACY_PUBLIC_THEME_KEY);
  const light = JSON.stringify(themeCookie("light", false));
  const dark = JSON.stringify(themeCookie("dark", false));
  return `(function(){
var m=document.cookie.split("; ").filter(function(c){return c.indexOf(${cookie}+"=")===0})[0];
var v=m?m.slice(${cookie}.length+1):null;
if(v===null){try{var l=localStorage.getItem(${legacy});if(l==="paper"||l==="obsidian"){v=l==="paper"?"light":"dark";
document.cookie=(v==="light"?${light}:${dark})+(location.protocol==="https:"?"; Secure":"");
localStorage.removeItem(${legacy})}}catch(e){}}
var d=v==="light"?false:v==="system"?window.matchMedia(${JSON.stringify(SYSTEM_DARK_QUERY)}).matches:true;
document.documentElement.classList.toggle("dark",d)})()`;
}

/**
 * First in `<body>`: the paper classes follow the `.dark` class the head script settled, before any
 * content is painted.
 */
export function bodyThemeScript(paperClasses: readonly string[]): string {
  const names = JSON.stringify(paperClasses).slice(1, -1);
  return `(function(){
var l=document.body.classList;
l[document.documentElement.classList.contains("dark")?"remove":"add"](${names})})()`;
}

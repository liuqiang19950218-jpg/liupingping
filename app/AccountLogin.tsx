"use client";
import { useState } from "react";
import "./account-auth.css";

export function AccountLogin({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [accountId, setAccountId] = useState("ADMIN");
  const [password, setPassword] = useState("");
  const [rememberMe, setRememberMe] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: React.FormEvent) => { event.preventDefault(); setBusy(true); setMessage(""); try { const response=await fetch("/api/auth/login",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({accountId,password,rememberMe})}); const payload=await response.json(); if(!response.ok) throw new Error(payload.error??"登录失败"); setPassword(""); onLoggedIn(); } catch(error) { setMessage(error instanceof Error?error.message:"登录失败"); } finally { setBusy(false); } };
  return <main className="account-login-page"><section className="account-login-card"><div className="account-login-copy"><span>AR RECONCILIATION</span><h1>季度对账系统</h1><p>使用区域账号或管理员账号登录。区域账号仅能处理本区域业务数据；对账看板保持全区域查看。</p><ul><li>单一独立账号体系</li><li>服务端会话与区域权限</li><li>同账号最多 5–7 个并发会话</li></ul></div><form className="account-login-form" onSubmit={submit}><h2>账号登录</h2><label>账号 ID 或账号名称<input value={accountId} onChange={(event)=>setAccountId(event.target.value)} autoComplete="username" required /></label><label>密码<input value={password} onChange={(event)=>setPassword(event.target.value)} type="password" autoComplete="current-password" required /></label><label className="account-remember-me"><input type="checkbox" checked={rememberMe} onChange={(event) => setRememberMe(event.target.checked)} />30天内记住我</label><button disabled={busy} type="submit">{busy?"正在验证…":"登录"}</button>{message&&<p role="alert" className="account-message">{message}</p>}<small>初始密码须由受控初始化流程设置，系统不提供默认密码。</small></form></section></main>;
}

export function ChangePassword({ onClose }: { onClose: () => void }) {
  const [currentPassword,setCurrentPassword]=useState(""); const [newPassword,setNewPassword]=useState(""); const [message,setMessage]=useState(""); const [busy,setBusy]=useState(false);
  const submit=async(event:React.FormEvent)=>{event.preventDefault();setBusy(true);setMessage("");try{const r=await fetch("/api/auth/password",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({currentPassword,newPassword})});const p=await r.json();if(!r.ok)throw new Error(p.error??"修改失败");setMessage("密码已修改，当前会话已失效，请重新登录。");}catch(error){setMessage(error instanceof Error?error.message:"修改失败");}finally{setBusy(false);}};
  return <div className="account-modal-backdrop"><form className="account-password-dialog" onSubmit={submit}><header><h2>修改密码</h2><button type="button" onClick={onClose}>关闭</button></header><label>当前密码<input type="password" value={currentPassword} onChange={e=>setCurrentPassword(e.target.value)} required /></label><label>新密码（至少 12 位）<input type="password" value={newPassword} onChange={e=>setNewPassword(e.target.value)} minLength={12} required /></label><button disabled={busy} type="submit">{busy?"正在提交…":"确认修改"}</button>{message&&<p className="account-message">{message}</p>}</form></div>;
}

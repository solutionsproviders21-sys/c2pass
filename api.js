const API = "https://lwarunsjwnpbaxuubbgt.supabase.co", PK = "sb_publishable_m76jbmEkyjaj9Z2enw1R9Q_SQtFunLH";
async function rpc(f, b) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 15e3);
  try {
    const r = await fetch(API + "/rest/v1/rpc/" + f, { method: "POST", headers: { apikey: PK, "content-type": "application/json" }, body: JSON.stringify(b), signal: c.signal });
    if (!r.ok) throw new Error(r.status);
    return await r.json();
  } finally {
    clearTimeout(t);
  }
}

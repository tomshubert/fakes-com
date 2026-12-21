// Is an email domain on Google Workspace (its mail handled by Gmail)? Looks up the domain's MX records over
// DNS-over-HTTPS. Personal Gmail addresses (gmail.com, googlemail.com) are not offices and are refused here.
const PERSONAL = new Set(["gmail.com", "googlemail.com"]);
const GOOGLE_MX = /(^|\.)(aspmx\.l\.google\.com|googlemail\.com|smtp\.google\.com|google\.com)\.?$/i;

export async function isGoogleWorkspace(domain) {
  domain = String(domain || "").toLowerCase();
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) || PERSONAL.has(domain)) return false;
  try {
    const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`, { headers: { accept: "application/dns-json" } });
    if (!r.ok) return false;
    const answers = ((await r.json()).Answer || []).filter((a) => a.type === 15);
    return answers.some((a) => GOOGLE_MX.test(String(a.data || "").split(/\s+/).pop()));
  } catch { return false; }
}
export const isPersonalGmail = (domain) => PERSONAL.has(String(domain || "").toLowerCase());
export const isGoogleKey = (tid) => String(tid || "").startsWith("g:");

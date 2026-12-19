// "Tell another office" window, shared by the sign-up page (after payment) and the account page.
// opts: { api(body) -> Promise<json>, link }  (api sends the signed-in admin's token)
const esc = (s) => String(s ?? "").replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
const STYLE = `dialog.refer{max-width:560px;width:calc(100% - 32px);padding:0;border:1px solid var(--rule);border-radius:8px;background:var(--paper);color:var(--ink)}
dialog.refer::backdrop{background:rgba(0,0,0,.45)}
dialog.refer .in{padding:20px 22px 22px}
dialog.refer h2{margin:0 0 8px}
dialog.refer label{display:block;font-weight:600;margin:10px 0 4px}
dialog.refer input{width:100%;box-sizing:border-box;font:inherit;padding:8px 10px;border:1px solid var(--rule);border-radius:4px;background:var(--card,var(--paper));color:var(--ink)}
dialog.refer .row{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}
dialog.refer .res{margin:12px 0 0;padding-left:18px}`;

export function openReferral({ api, link }) {
  let d = document.getElementById("referDlg");
  if (!d) {
    const st = document.createElement("style"); st.textContent = STYLE; document.head.appendChild(st);
    d = document.createElement("dialog"); d.id = "referDlg"; d.className = "refer"; d.setAttribute("aria-labelledby", "referTitle");
    d.innerHTML = `<form class="in" method="dialog" novalidate>
      <h2 id="referTitle">Tell another office</h2>
      <p>Type up to 5 email addresses. We'll send each one a short, friendly note saying you recommended us, with a link to take a look. Nothing else, and no follow-ups.</p>
      ${[1, 2, 3, 4, 5].map((i) => `<label for="ref${i}">Email address ${i}${i > 1 ? " (optional)" : ""}</label><input id="ref${i}" type="email" autocomplete="off" maxlength="254">`).join("")}
      <div class="row"><button type="submit" class="btn" id="referSend">Send</button><button type="button" class="btn ghost" id="referClose">Close</button></div>
      <p class="msg" id="referMsg" role="status"></p>
      <p class="muted" style="font-size:14px">Or share your link yourself: <a href="${esc(link)}">${esc(link)}</a></p>
    </form>`;
    document.body.appendChild(d);
    d.querySelector("#referClose").addEventListener("click", () => d.close());
    d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
    d.querySelector("form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const emails = [1, 2, 3, 4, 5].map((i) => d.querySelector("#ref" + i).value.trim()).filter(Boolean);
      const msg = d.querySelector("#referMsg"), btn = d.querySelector("#referSend");
      if (!emails.length) { msg.textContent = "Enter at least one email address."; d.querySelector("#ref1").focus(); return; }
      btn.disabled = true; msg.textContent = "Sending…";
      const r = await api({ action: "refer", emails }).catch(() => ({ error: "Something went wrong. Please try again." }));
      btn.disabled = false;
      if (r.error) { msg.textContent = r.error; return; }
      msg.innerHTML = (r.sent ? `Thank you! Sent to ${r.sent} ${r.sent === 1 ? "office" : "offices"}.` : "Nothing was sent.") +
        `<ul class="res">${r.results.map((x) => `<li>${esc(x.email)}: ${esc(x.status)}</li>`).join("")}</ul>`;
      [1, 2, 3, 4, 5].forEach((i) => { const f = d.querySelector("#ref" + i); if (r.results.find((x) => x.email === f.value.trim().toLowerCase() && x.status === "sent")) f.value = ""; });
    });
  }
  d.querySelector("#referMsg").textContent = "";
  d.showModal();
  d.querySelector("#ref1").focus();
}

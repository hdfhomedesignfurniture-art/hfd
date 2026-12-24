const fs=require('fs');
let s=fs.readFileSync('HFD/assets/js/store.js','utf8');
const pairs=[
['toast("Your cart is empty");','toast("Your cart is empty","warning");'],
['toast("Thanks - your message is ready for the HFD team");','toast("Thanks - your message is ready for the HFD team","success");'],
['toast("Thank you for subscribing!");','toast("Thank you for subscribing!","success");'],
['toast("Signed in successfully");','toast("Signed in successfully","success");'],
['toast("Account created successfully");','toast("Account created successfully","success");'],
['toast(data.payment?.error ? "Order saved. " + data.payment.error : "Order placed successfully. We will contact you to confirm delivery.");','toast(data.payment?.error ? "Order saved. " + data.payment.error : "Order placed successfully. We will contact you to confirm delivery.", data.payment?.error ? "warning" : "success");'],
['toast(err.message || "Checkout failed");','toast(err.message || "Checkout failed","error");'],
['toast(error.message || "Registration failed");','toast(error.message || "Registration failed","error");'],
['toast(error.message || "Unable to sign in");','toast(error.message || "Unable to sign in","error");'],
['toast("Supabase is not configured. Demo registration is disabled for safety.");','toast("Supabase is not configured. Demo registration is disabled for safety.","error");'],
['toast("Supabase is not configured. Secure login is unavailable.");','toast("Supabase is not configured. Secure login is unavailable.","error");'],
];
for(const [a,b] of pairs){ if(!s.includes(a)){console.error('MISS',a); process.exit(2);} s=s.split(a).join(b); }
fs.writeFileSync('HFD/assets/js/store.js',s);
let a=fs.readFileSync('HFD/assets/js/social-auth-ui.js','utf8');
a=a.replace('const t=document.querySelector(".toast"); if(t){t.textContent="Social sign-in is not active yet: Supabase is not configured.";t.classList.add("show");} return;','(window.toast||window.HFD_toast||function(m){const t=document.querySelector(".toast");if(t){t.textContent=m;t.classList.add("show");}})("Social sign-in is not active yet: Supabase is not configured.","error"); return;');
a=a.replace('const t=document.querySelector(".toast"); if(t){t.textContent=error.message || "Social sign-in failed";t.classList.add("show");} button.disabled=false;','(window.toast||function(m){const t=document.querySelector(".toast");if(t){t.textContent=m;t.classList.add("show");}})(error.message || "Social sign-in failed","error"); button.disabled=false;');
fs.writeFileSync('HFD/assets/js/social-auth-ui.js',a);
console.log('ok');

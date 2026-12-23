# 💖 JJRMMAS Online — Friends Website

Accounts, friend requests, JJRMMAS group chat, private chat, online memories aur funny sticker studio — sab kuch ek website me!

**Made by SHANX 👑**

## 🚀 Render par deploy karne ke steps (free)

1. **GitHub account banao** — https://github.com par free sign up karo (email + password, verify karo).
2. **Nayi repository banao** — GitHub me `+` button → *New repository* → naam: `jjrmmas` → Create.
3. **Files upload karo** — Repo me *Add file → Upload files* → is project ki saari files upload kar do
   (`server.js`, `package.json`, `render.yaml`, `README.md`, `.gitignore`, aur `public` folder pura).
   ⚠️ `data.json` upload MAT karna — server pehli baar khud saare doston ke accounts bana dega.
4. **Render account banao** — https://render.com par *Sign up with GitHub* karo.
5. **Web Service banao** — Dashboard → *New +* → *Web Service* → apna `jjrmmas` repo select karo
   → settings `render.yaml` se khud aa jayengi (kuch change mat karo) → *Create Web Service*.
6. **Link mil jayega** — 2–3 minute me `https://jjrmmas.onrender.com` type ka link banega.
   Usi ko doston ko bhej do! 📲

> Render free plan me website 15 minute inactive rahe to so jati hai — pehle visitor ko
> khulne me ~30–50 second lag sakta hai, normal hai.

## 👥 Pehli baar khulne par

Server khud 7 accounts bana deta hai — username naam hota hai, password `naam@123`
(jaise `shashank` / `shashank@123`). Har dost apne account se login karke group chat,
friend request aur private chat kar sakta hai.

## 💻 Local chalana

```bash
npm install   # koi dependency nahi hai, phir bhi chala sakte ho
node server.js
# http://localhost:3000 par khulegi
```

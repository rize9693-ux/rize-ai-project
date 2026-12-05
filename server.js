import express from "express";
import multer from "multer";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import Database from "better-sqlite3";
import { fal } from "@fal-ai/client";
import { randomUUID } from "node:crypto";
import dotenv from "dotenv";

dotenv.config();

const required = ["JWT_SECRET", "FAL_KEY", "FAL_MODEL_ID"];
for (const key of required) {
  if (!process.env[key]) console.warn(`Missing environment setting: ${key}`);
}
if (process.env.FAL_KEY) fal.config({ credentials: process.env.FAL_KEY });

const app = express();
const db = new Database(process.env.DB_FILE || "./rize.sqlite");
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    credits INTEGER NOT NULL DEFAULT 30,
    role TEXT NOT NULL DEFAULT 'user',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    fal_request_id TEXT NOT NULL,
    model_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'IN_QUEUE',
    video_url TEXT,
    refunded INTEGER NOT NULL DEFAULT 0,
    cost INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(user_id) REFERENCES users(id)
  );
`);

app.use(express.json({ limit: "2mb" }));
app.use(express.static("public"));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!file.mimetype?.startsWith("image/")) return cb(new Error("Image ဖိုင်သာ တင်နိုင်ပါတယ်။"));
    cb(null, true);
  }
});

function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  try {
    if (!token) throw new Error("Missing token");
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: "Login ပြန်ဝင်ပေးပါ။" });
  }
}
function safeUser(id) {
  return db.prepare("SELECT id,email,credits,role FROM users WHERE id=?").get(id);
}
function signUser(user) {
  return jwt.sign({ id: user.id, email: user.email, role: user.role }, process.env.JWT_SECRET, { expiresIn: "7d" });
}
function videoUrlFrom(data) {
  const seen = new Set();
  function walk(value) {
    if (!value || typeof value !== "object" || seen.has(value)) return null;
    seen.add(value);
    if (typeof value.url === "string" && /\.(mp4|webm|mov)(\?|$)/i.test(value.url)) return value.url;
    if (typeof value.video_url === "string") return value.video_url;
    if (typeof value.url === "string" && value.url.startsWith("https://")) return value.url;
    for (const v of Object.values(value)) {
      const found = walk(v);
      if (found) return found;
    }
    return null;
  }
  return walk(data);
}
function refund(job) {
  if (!job || job.refunded) return;
  db.prepare("UPDATE users SET credits=credits+? WHERE id=?").run(job.cost || 0, job.user_id);
  db.prepare("UPDATE jobs SET refunded=1 WHERE id=?").run(job.id);
}

app.post("/api/auth/register", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = String(req.body.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "မှန်ကန်တဲ့ Email ထည့်ပေးပါ။" });
    if (password.length < 8) return res.status(400).json({ error: "Password အနည်းဆုံး ၈ လုံးရှိရပါမယ်။" });
    const hash = await bcrypt.hash(password, 12);
    const info = db.prepare("INSERT INTO users(email,password_hash,credits) VALUES(?,?,30)").run(email, hash);
    const user = safeUser(info.lastInsertRowid);
    res.json({ token: signUser(user), credits: user.credits });
  } catch (e) {
    res.status(400).json({ error: e.code === "SQLITE_CONSTRAINT_UNIQUE" ? "ဒီ Email နဲ့ အကောင့်ရှိပြီးသားပါ။" : "အကောင့်ဖွင့်မရပါ။" });
  }
});

app.post("/api/auth/login", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const user = db.prepare("SELECT * FROM users WHERE email=?").get(email);
  if (!user || !(await bcrypt.compare(String(req.body.password || ""), user.password_hash))) {
    return res.status(401).json({ error: "Email သို့မဟုတ် Password မှားနေပါတယ်။" });
  }
  const clean = safeUser(user.id);
  res.json({ token: signUser(clean), credits: clean.credits });
});

app.get("/api/health", (_req, res) => res.json({ ok: true }));

app.get("/api/me", auth, (req, res) => {
  const user = safeUser(req.user.id);
  if (!user) return res.status(401).json({ error: "အကောင့်မတွေ့ပါ။" });
  res.json(user);
});

app.post("/api/videos", auth, upload.single("image"), async (req, res) => {
  let debited = false;
  let cost = 0;
  try {
    if (!process.env.FAL_KEY || !process.env.FAL_MODEL_ID) {
      return res.status(503).json({ error: "Server မှာ FAL_KEY နဲ့ FAL_MODEL_ID မသတ်မှတ်ရသေးပါ။" });
    }
    const prompt = String(req.body.prompt || "").trim();
    const mode = req.body.mode === "image" ? "image" : "text";
    const duration = Number(req.body.duration);
    if (!prompt) return res.status(400).json({ error: "Video prompt ရေးပေးပါ။" });
    if (![5, 10].includes(duration)) return res.status(400).json({ error: "ကြာချိန်ကို 5 သို့မဟုတ် 10 စက္ကန့်ရွေးပါ။" });
    if (mode === "image" && !req.file) return res.status(400).json({ error: "ဓာတ်ပုံရွေးပေးပါ။" });

    cost = duration === 5 ? 15 : 30;
    const debit = db.prepare("UPDATE users SET credits=credits-? WHERE id=? AND credits>=?").run(cost, req.user.id, cost);
    if (!debit.changes) return res.status(402).json({ error: "Credits မလုံလောက်ပါ။" });
    debited = true;

    const input = { prompt };
    const durationField = process.env.FAL_DURATION_FIELD || "duration";
    input[durationField] = duration;
    if (mode === "image") {
      const imageFile = new File([req.file.buffer], req.file.originalname || "upload.jpg", { type: req.file.mimetype });
      const imageUrl = await fal.storage.upload(imageFile);
      input[process.env.FAL_IMAGE_FIELD || "image_url"] = imageUrl;
    }

    const modelId = process.env.FAL_MODEL_ID;
    const queued = await fal.queue.submit(modelId, { input });
    const localId = randomUUID();
    db.prepare("INSERT INTO jobs(id,user_id,fal_request_id,model_id,status,cost) VALUES(?,?,?,?,?,?)")
      .run(localId, req.user.id, queued.request_id, modelId, queued.status || "IN_QUEUE", cost);
    debited = false;
    res.json({ requestId: localId, credits: safeUser(req.user.id).credits });
  } catch (e) {
    if (debited) db.prepare("UPDATE users SET credits=credits+? WHERE id=?").run(cost, req.user.id);
    console.error(e);
    res.status(500).json({ error: e.message || "Video တောင်းဆိုမှု မအောင်မြင်ပါ။ Credit ပြန်ထည့်ပေးထားပါတယ်။" });
  }
});

app.get("/api/videos/:id", auth, async (req, res) => {
  const job = db.prepare("SELECT * FROM jobs WHERE id=? AND user_id=?").get(req.params.id, req.user.id);
  if (!job) return res.status(404).json({ error: "ဒီ Video Job ကို မတွေ့ပါ။" });
  try {
    const status = await fal.queue.status(job.model_id, { requestId: job.fal_request_id });
    if (status.status === "COMPLETED") {
      try {
        const result = await fal.queue.result(job.model_id, { requestId: job.fal_request_id });
        const videoUrl = videoUrlFrom(result.data || result);
        if (!videoUrl) throw new Error("Model က Video URL မပြန်ပေးခဲ့ပါ။ FAL model ရဲ့ output schema ကို စစ်ဆေးပါ။");
        db.prepare("UPDATE jobs SET status='COMPLETED',video_url=? WHERE id=?").run(videoUrl, job.id);
        return res.json({ status: "COMPLETED", videoUrl, credits: safeUser(req.user.id).credits });
      } catch (e) {
        db.prepare("UPDATE jobs SET status='FAILED' WHERE id=?").run(job.id);
        if (!job.refunded) {
          db.prepare("UPDATE users SET credits=credits+? WHERE id=?").run(job.cost, job.user_id);
          db.prepare("UPDATE jobs SET refunded=1 WHERE id=?").run(job.id);
        }
        return res.json({ status: "FAILED", error: e.message, credits: safeUser(req.user.id).credits });
      }
    }
    db.prepare("UPDATE jobs SET status=? WHERE id=?").run(status.status || "IN_PROGRESS", job.id);
    res.json({ status: status.status || "IN_PROGRESS", credits: safeUser(req.user.id).credits });
  } catch (e) {
    console.error(e);
    res.status(502).json({ error: "Video status စစ်မရသေးပါ။ ခဏနေရင် ပြန်စစ်ပါ။" });
  }
});

// Admin credit adjustment. Set ADMIN_SECRET in .env and send it as x-admin-secret.
app.post("/api/admin/credits", auth, (req, res) => {
  if (!process.env.ADMIN_SECRET || req.headers["x-admin-secret"] !== process.env.ADMIN_SECRET) {
    return res.status(403).json({ error: "Admin access denied" });
  }
  const email = String(req.body.email || "").trim().toLowerCase();
  const amount = Number(req.body.amount);
  if (!email || !Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 100000) {
    return res.status(400).json({ error: "Email နဲ့ မှန်ကန်တဲ့ credit amount ထည့်ပါ။" });
  }
  const result = db.prepare("UPDATE users SET credits=MAX(0,credits+?) WHERE email=?").run(amount, email);
  if (!result.changes) return res.status(404).json({ error: "User မတွေ့ပါ။" });
  res.json({ success: true, user: db.prepare("SELECT email,credits FROM users WHERE email=?").get(email) });
});

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(400).json({ error: err.message || "Request မမှန်ပါ။" });
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`RIZE AI running on http://localhost:${port}`));

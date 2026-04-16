const { Bot } = require("grammy");
const Groq = require("groq-sdk");

// --- Config ---
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const GROQ_API_KEY = process.env.GROQ_API_KEY;
const ALLOWED_USER_IDS = process.env.ALLOWED_USER_IDS
  ? process.env.ALLOWED_USER_IDS.split(",").map(Number)
  : []; // empty = anyone can use. Add your Telegram user ID to lock it down.

if (!TELEGRAM_TOKEN || !GROQ_API_KEY) {
  console.error("Missing TELEGRAM_TOKEN or GROQ_API_KEY env vars");
  process.exit(1);
}

const groq = new Groq({ apiKey: GROQ_API_KEY });
const bot = new Bot(TELEGRAM_TOKEN);

// Per-user conversation history (in-memory, resets on restart)
const conversations = new Map();
const MAX_HISTORY = 40;

const SYSTEM_PROMPT = `You are a helpful AI assistant available 24/7 via Telegram. You're chatting with your user who may ask you anything — help with their fitness app, general questions, coding, brainstorming, etc.

Be concise since this is a chat app. Use short paragraphs. Keep responses under 2000 characters unless the user asks for detail.`;

function getUserHistory(userId) {
  if (!conversations.has(userId)) {
    conversations.set(userId, []);
  }
  return conversations.get(userId);
}

function addMessage(userId, role, content) {
  const history = getUserHistory(userId);
  history.push({ role, content });
  while (history.length > MAX_HISTORY) {
    history.shift();
  }
}

function isAllowed(userId) {
  if (ALLOWED_USER_IDS.length === 0) return true;
  return ALLOWED_USER_IDS.includes(userId);
}

bot.command("start", (ctx) => {
  if (!isAllowed(ctx.from.id)) return ctx.reply("Not authorized.");
  ctx.reply(
    "Yo! I'm your 24/7 AI assistant. Just send me a message.\n\n" +
      "/clear - Reset conversation\n" +
      "/id - Get your Telegram user ID"
  );
});

bot.command("clear", (ctx) => {
  if (!isAllowed(ctx.from.id)) return ctx.reply("Not authorized.");
  conversations.delete(ctx.from.id);
  ctx.reply("Conversation cleared.");
});

bot.command("id", (ctx) => {
  ctx.reply(`Your Telegram user ID: ${ctx.from.id}`);
});

bot.on("message:text", async (ctx) => {
  const userId = ctx.from.id;
  if (!isAllowed(userId)) {
    return ctx.reply("Not authorized.");
  }

  const userMessage = ctx.message.text;
  addMessage(userId, "user", userMessage);

  await ctx.replyWithChatAction("typing");

  try {
    const messages = [
      { role: "system", content: SYSTEM_PROMPT },
      ...getUserHistory(userId),
    ];

    // Retry up to 3 times on rate limit, with increasing delay
    let reply;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const completion = await groq.chat.completions.create({
          model: "llama-3.3-70b-versatile",
          messages,
          max_tokens: 1024,
          temperature: 0.7,
        });
        reply = completion.choices[0]?.message?.content || "Sorry, got an empty response.";
        break;
      } catch (apiErr) {
        if (apiErr.status === 429 && attempt < 2) {
          const wait = (attempt + 1) * 5; // 5s, 10s
          await new Promise((r) => setTimeout(r, wait * 1000));
          await ctx.replyWithChatAction("typing");
          continue;
        }
        throw apiErr;
      }
    }

    addMessage(userId, "assistant", reply);

    if (reply.length <= 4096) {
      await ctx.reply(reply);
    } else {
      const chunks = reply.match(/.{1,4096}/gs) || [];
      for (const chunk of chunks) {
        await ctx.reply(chunk);
      }
    }
  } catch (err) {
    console.error("Groq error:", err.message);
    if (err.status === 429) {
      await ctx.reply("Rate limited — wait about 30 seconds and try again.");
    } else {
      await ctx.reply("Something went wrong. Try again.");
    }
  }
});

bot.catch((err) => {
  console.error("Bot error:", err.message);
});

bot.start();
console.log("Bot is running...");

const { 
    default: makeWASocket, 
    useMultiFileAuthState, 
    DisconnectReason, 
    delay,
    downloadMediaMessage 
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const qrcode = require('qrcode-terminal');
const fs = require('fs');
const axios = require('axios');
const Jimp = require('jimp'); // Image Editing Powerhouse
const { GoogleGenerativeAI } = require("@google/generative-ai");
const express = require('express');
require('dotenv').config();

// --- SERVER FOR 24/7 UPTIME ---
const app = express();
app.get('/', (req, res) => res.send('<h1>Olavi AI Engine Running...</h1>'));
app.listen(process.env.PORT || 3000, () => console.log('🌍 Server Online'));

// --- CONFIGURATION ---
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-2.0-flash-exp" }); // Best for multimodal

// User Memory
const DB_FILE = './users.json';
let usersDB = {};
if (fs.existsSync(DB_FILE)) {
    try { usersDB = JSON.parse(fs.readFileSync(DB_FILE)); } catch { usersDB = {}; }
} else { fs.writeFileSync(DB_FILE, JSON.stringify({})); }

function markUserAsSeen(jid) {
    usersDB[jid] = true;
    fs.writeFileSync(DB_FILE, JSON.stringify(usersDB, null, 2));
}

// --- HELPER: Clean Prompt ---
function cleanPrompt(prompt) {
    return prompt.replace(/[^a-zA-Z0-9 ,]/g, '').substring(0, 400);
}

// --- HELPER: Image Downloader ---
async function downloadImage(magicPrompt, seed) {
    const cleanedPrompt = cleanPrompt(magicPrompt);
    const pollUrl = `https://image.pollinations.ai/prompt/${encodeURIComponent(cleanedPrompt)}?width=1280&height=1280&model=flux&seed=${seed}&nologo=true`;
    try {
        const response = await axios.get(pollUrl, {
            responseType: 'arraybuffer',
            timeout: 60000,
            headers: { 'User-Agent': 'Mozilla/5.0' }
        });
        return Buffer.from(response.data);
    } catch (err) { return null; }
}

async function startOlavi() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info');
    const sock = makeWASocket({
        auth: state,
        printQRInTerminal: true,
        browser: ["Olavi AI", "Mr.Kael Edition", "20.0"]
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = (lastDisconnect.error instanceof Boom)?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) startOlavi();
        } else if (connection === 'open') console.log('✅ Olavi Master Engine Connected!');
    });

    // Call Rejection
    sock.ev.on('call', async (callEvent) => {
        const call = callEvent[0];
        if (call.status === 'offer') {
            await sock.sendMessage(call.from, { text: '📞 *Auto-Reply:* Calls disabled. Please message me.' });
        }
    });

    sock.ev.on('messages.upsert', async m => {
        const msg = m.messages[0];
        if (!msg.message || msg.key.fromMe) return;

        const from = msg.key.remoteJid;
        const text = msg.message.conversation || msg.message.extendedTextMessage?.text || msg.message.imageMessage?.caption || "";
        const isVoice = msg.message.audioMessage;
        const isImage = msg.message.imageMessage;

        // --- 1. Welcome Message ---
        if (!usersDB[from]) {
            try {
                if(fs.existsSync('./logo.jpg')) await sock.sendMessage(from, { image: fs.readFileSync('./logo.jpg'), caption: '👋 *Welcome to Olavi AI!*' });
                await delay(1000);
                if(fs.existsSync('./welcome.mp3')) await sock.sendMessage(from, { audio: fs.readFileSync('./welcome.mp3'), mimetype: 'audio/mp4', ptt: false });
                
                const menu = `🚀 *OLAVI COMMAND CENTER*\n\n` +
                             `🎨 *.gen <idea>* - Generate 2K Art\n` +
                             `📸 *.kaelstyle* - Cartoon Yourself\n` +
                             `✍️ *.typekael <text>* - Add text to image\n` +
                             `🍎 *.filter apple* - iPhone Look\n` +
                             `🌑 *.filter bw* - Black & White\n` +
                             `🖼️ *.sticker* - Make Sticker\n` +
                             `\n_Created by Mr. Kael_`;
                             
                await sock.sendMessage(from, { text: menu });
                markUserAsSeen(from);
            } catch (err) { console.log("Welcome Skip"); }
        }

        // --- 2. VOICE HANDLER ---
        if (isVoice) {
            try {
                await sock.sendMessage(from, { text: '🎙️ *Listening...*' });
                const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: console });
                const audioBase64 = buffer.toString("base64");
                const result = await model.generateContent([
                    { inlineData: { mimeType: "audio/ogg", data: audioBase64 } },
                    { text: "Listen. If user asks for image, reply 'IMG: <prompt>'. Else reply normally." }
                ]);
                const replyText = result.response.text().trim();
                
                if (replyText.startsWith('IMG:')) {
                    await generateImage(sock, from, replyText.replace('IMG:', '').trim());
                } else {
                    await sock.sendMessage(from, { text: `🤖 ${replyText}` });
                }
            } catch (error) { await sock.sendMessage(from, { text: "❌ Voice Error." }); }
            return;
        }

        // --- 3. WADAN EDITOR (.typekael) ---
        if (isImage && text.toLowerCase().startsWith('.typekael')) {
            try {
                const userText = text.replace('.typekael', '').trim();
                if (!userText) return await sock.sendMessage(from, { text: '⚠️ Please type text. Ex: .typekael Good Morning' });

                await sock.sendMessage(from, { text: '✍️ *Adding Text (Mr. Kael Style)...*' });
                
                const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: console });
                const image = await Jimp.read(buffer);
                
                // Resize if too huge (to prevent lag)
                if (image.getWidth() > 2000) image.resize(1920, Jimp.AUTO);

                // Load Font (White text with shadow effect simulated manually or standard font)
                const font = await Jimp.loadFont(Jimp.FONT_SANS_64_WHITE);
                
                // Calculate position (Center / Bottom-ish)
                const textWidth = Jimp.measureText(font, userText);
                const x = (image.getWidth() - textWidth) / 2;
                const y = image.getHeight() - 200; // Bottom area

                image.print(font, x, y, userText, image.getWidth());
                
                const editedBuffer = await image.getBufferAsync(Jimp.MIME_JPEG);
                
                await sock.sendMessage(from, { 
                    image: editedBuffer, 
                    caption: `✅ *Created by Olavi (Mr. Kael)*` 
                });

            } catch (err) {
                console.log(err);
                await sock.sendMessage(from, { text: '❌ Edit Failed.' });
            }
            return;
        }

        // --- 4. IMAGE FILTERS (Lightroom Style) ---
        if (isImage && text.toLowerCase().startsWith('.filter')) {
            try {
                const type = text.replace('.filter', '').trim();
                await sock.sendMessage(from, { text: `🎨 *Applying Filter: ${type.toUpperCase()}...*` });
                
                const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: console });
                const image = await Jimp.read(buffer);

                switch (type) {
                    case 'apple': // Bright & Vibrant
                        image.brightness(0.1).contrast(0.2).saturate(0.2);
                        break;
                    case 'bw': // Black & White
                        image.greyscale().contrast(0.3);
                        break;
                    case 'vintage': // Sepia toneish
                        image.sepia().contrast(0.1);
                        break;
                    case 'dark': // Moody
                        image.brightness(-0.2).contrast(0.4);
                        break;
                    default:
                        return await sock.sendMessage(from, { text: '⚠️ Filters: apple, bw, vintage, dark' });
                }

                const editedBuffer = await image.getBufferAsync(Jimp.MIME_JPEG);
                await sock.sendMessage(from, { image: editedBuffer, caption: `✨ *Filter Applied: ${type}*` });

            } catch (err) {
                console.log(err);
                await sock.sendMessage(from, { text: '❌ Filter Failed.' });
            }
            return;
        }

        // --- 5. STICKER MAKER ---
        if (isImage && text.toLowerCase() === '.sticker') {
            try {
                const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: console });
                await sock.sendMessage(from, { sticker: buffer });
            } catch (e) {
                await sock.sendMessage(from, { text: '❌ Sticker Error.' });
            }
            return;
        }

        // --- 6. KAEL STYLE (Cartoon) ---
        if (isImage && text.toLowerCase().includes('.kaelstyle')) {
            try {
                await sock.sendMessage(from, { text: '🎨 *Processing Kael Style...*' });
                const buffer = await downloadMediaMessage(msg, 'buffer', {}, { logger: console });
                const result = await model.generateContent([
                    { inlineData: { mimeType: "image/jpeg", data: buffer.toString("base64") } },
                    { text: "Describe image details. Return prompt for 'GTA/Comic Book Style' recreation." }
                ]);
                await generateImage(sock, from, result.response.text() + ", comic style");
            } catch (e) { console.log(e); }
            return;
        }

        // --- 7. GEN AI ---
        if (text.toLowerCase().startsWith('.gen')) {
            await generateImage(sock, from, text.replace('.gen', '').trim());
        }
    });
}

async function generateImage(sock, from, prompt) {
    if (!prompt) return await sock.sendMessage(from, { text: '⚠️ No prompt!' });
    await sock.sendMessage(from, { text: '👨‍💻 *Olavi:* Generating...' });

    try {
        const geminiTask = `Enhance: "${prompt}". Add: 2k, cinematic. Return ONLY keywords.`;
        const result = await model.generateContent(geminiTask);
        const magicPrompt = result.response.text().trim();
        
        let imageData = null;
        for (let i = 0; i < 3; i++) {
            imageData = await downloadImage(magicPrompt, Math.floor(Math.random() * 1000000));
            if (imageData) break;
            await delay(2000);
        }

        if (imageData) {
            const caption = `🖼️ *OLAVI ENGINE*\n✨ *Prompt:* ${magicPrompt}\n👤 *Creator:* Mr. Kael`;
            await sock.sendMessage(from, { image: imageData, mimetype: 'image/jpeg', caption: caption });
        } else {
            await sock.sendMessage(from, { text: '❌ Failed.' });
        }
    } catch (error) {
        await sock.sendMessage(from, { text: '❌ Error.' });
    }
}

startOlavi();
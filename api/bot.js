const admin = require("firebase-admin");

if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    databaseURL: process.env.FIREBASE_DB_URL
  });
}

const db = admin.database();
const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_CHAT_ID = process.env.ADMIN_CHAT_ID;

async function tgApi(method, body) {
  const res = await fetch(`https://telegram.org{BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  return res.json();
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(200).send("TOURNEX ESPORTS Bot Live");

  try {
    const body = req.body;

    // 1. Cashfree Order Creation (₹10 = 900 Gems)
    if (body.action === "create_cashfree_order") {
      const { tgId, ign, amount, gems } = body;
      const orderId = "TX_" + Date.now();

      await db.ref(`pending_orders/${orderId}`).set({
        tgId: String(tgId),
        ign: ign || "Player",
        amount: Number(amount),
        gems: Number(gems),
        status: "CREATED",
        createdAt: Date.now()
      });

      const cfRes = await fetch("https://cashfree.com", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-version": "2023-08-01",
          "x-client-id": process.env.CASHFREE_APP_ID,
          "x-client-secret": process.env.CASHFREE_SECRET_KEY
        },
        body: JSON.stringify({
          order_id: orderId,
          order_amount: Number(amount),
          order_currency: "INR",
          customer_details: {
            customer_id: String(tgId),
            customer_name: ign || "Player",
            customer_phone: "9999999999"
          },
          order_meta: {
            return_url: `${process.env.WEBAPP_URL}?order_id={order_id}`,
            notify_url: `${process.env.WEBAPP_URL}/api/bot`
          }
        })
      });

      const cfData = await cfRes.json();
      return res.status(200).json({
        ok: Boolean(cfData.payment_session_id),
        payment_session_id: cfData.payment_session_id,
        orderId
      });
    }

    // 2. Cashfree Payment Success Webhook
    if (body.type === "PAYMENT_SUCCESS_WEBHOOK" && body.data?.order?.order_id?.startsWith("TX_")) {
      const orderId = body.data.order.order_id;
      const utr = body.data.payment?.bank_reference || orderId;
      const orderSnap = await db.ref(`pending_orders/${orderId}`).once("value");

      if (orderSnap.exists() && orderSnap.val().status !== "PAID") {
        const { tgId, ign, amount, gems } = orderSnap.val();
        await db.ref(`pending_orders/${orderId}`).update({ status: "PAID", utr });

        const userSnap = await db.ref(`users/${tgId}`).once("value");
        const curGems = userSnap.exists() ? (userSnap.val().gems || 0) : 0;
        await db.ref(`users/${tgId}`).update({ gems: curGems + Number(gems) });

        const revSnap = await db.ref("stats/tournex_deposit_total").once("value");
        const prevRev = revSnap.exists() ? Number(revSnap.val()) : 0;
        await db.ref("stats/tournex_deposit_total").set(prevRev + Number(amount));

        const now = new Date();
        const txId = "DEP" + Math.floor(10000 + Math.random() * 90000);
        await db.ref(`users/${tgId}/transactions/${txId}`).set({
          id: txId,
          title: `${gems} Entry Gems Pack`,
          sub: "Tap for Zigzag Receipt",
          displayAmt: `₹${amount}.00`,
          date: now.toLocaleDateString("en-GB"),
          time: now.toTimeString().slice(0, 5) + " hrs",
          item: `${gems} Entry Gems Pack`,
          itemAmt: `₹${amount}.00`,
          fee: "₹0.00 (FREE)",
          total: `₹${amount}.00`,
          status: "PAID",
          codeOrUtr: String(utr)
        });

        await tgApi("sendMessage", {
          chat_id: tgId,
          text: `💎 Payment Received! +${gems} Gems automatically added to your TOURNEX ESPORTS wallet.`
        });
        await tgApi("sendMessage", {
          chat_id: ADMIN_CHAT_ID,
          parse_mode: "HTML",
          text: `💰 <b>TOURNEX AUTO-DEPOSIT</b>\n👤 ${ign} (<code>${tgId}</code>)\n💵 Paid: ₹${amount} -> +${gems} Gems\n🔢 UTR: <code>${utr}</code>`
        });
      }
      return res.status(200).json({ ok: true });
    }

    // 3. Mini App Notifications (UID Verify & Payout Request)
    if (body.action === "notify_verify") {
      const { tgId, ign, uid, level } = body;
      await tgApi("sendMessage", {
        chat_id: ADMIN_CHAT_ID,
        parse_mode: "HTML",
        text: `🛡️ <b>TOURNEX ESPORTS — NEW PLAYER</b>\n\n` +
              `👤 <b>IGN:</b> ${ign}\n` +
              `🆔 <b>FF UID:</b> <code>${uid}</code>\n` +
              `⭐ <b>Level:</b> ${level}\n` +
              `📱 <b>TG ID:</b> <code>${tgId}</code>\n\n` +
              `<i>Check UID in Free Fire & approve:</i>`,
        reply_markup: {
          inline_keyboard: [
            [
              { text: "✅ Allow Simple", callback_data: `approve_simple_${tgId}` },
              { text: "☑️ Allow + Blue Tick ✓", callback_data: `approve_tick_${tgId}` }
            ],
            [{ text: "❌ Reject (<40 / Fake)", callback_data: `reject_${tgId}` }]
          ]
        }
      });
      return res.status(200).json({ ok: true });
    }

    if (body.action === "notify_payout") {
      const { tgId, ign, txId, method, dest, netAmt, totalDeducted } = body;
      await tgApi("sendMessage", {
        chat_id: ADMIN_CHAT_ID,
        parse_mode: "HTML",
        text: `💸 <b>PAYOUT REQUEST</b>\n\n` +
              `🧾 <b>Bill No:</b> <code>${txId}</code>\n` +
              `👤 <b>Player:</b> ${ign} (<code>${tgId}</code>)\n` +
              `💳 <b>Method:</b> ${method}\n` +
              `📩 <b>Send To:</b> <code>${dest}</code>\n` +
              `💰 <b>Net Send:</b> ₹${netAmt} (Deducted: ₹${totalDeducted})\n\n` +
              `Reply:\n<code>/pay ${tgId} ${txId} UTR_OR_16DIGIT_CODE</code>`
      });
      return res.status(200).json({ ok: true });
    }

    // 4. Telegram Bot Commands & Callbacks
    const update = body;

    if (update.message?.text?.startsWith("/start")) {
      await tgApi("sendMessage", {
        chat_id: update.message.chat.id,
        parse_mode: "HTML",
        text: `👑 <b>TOURNEX ESPORTS</b>\n\nPlay 1v1 Custom Rooms & Sunday Squad Championships!\n• Level 40+ Verified Players Only\n• 1,000 Gems = ₹1.00 | Min Payout ₹10`,
        reply_markup: {
          inline_keyboard: [
            [{ text: "🎮 OPEN TOURNEX ESPORTS", web_app: { url: process.env.WEBAPP_URL } }]
          ]
        }
      });
      return res.status(200).send("OK");
    }

    if (update.message?.text?.startsWith("/stats") && String(update.message.chat.id) === String(ADMIN_CHAT_ID)) {
      const revSnap = await db.ref("stats/tournex_deposit_total").once("value");
      const totalRev = revSnap.exists() ? revSnap.val() : 0;
      await tgApi("sendMessage", {
        chat_id: ADMIN_CHAT_ID,
        parse_mode: "HTML",
        text: `📊 <b>TOURNEX ESPORTS REVENUE STATS</b>\n\n💰 Total Tournex Cashfree Collection: <b>₹${totalRev}</b>`
      });
      return res.status(200).send("OK");
    }

    if (update.message?.text?.startsWith("/pay") && String(update.message.chat.id) === String(ADMIN_CHAT_ID)) {
      const parts = update.message.text.trim().split(/\s+/);
      if (parts.length < 4) {
        await tgApi("sendMessage", { chat_id: ADMIN_CHAT_ID, text: "⚠️ Format: /pay <tgId> <txId> <UTR_OR_CODE>" });
        return res.status(200).send("OK");
      }
      const [, targetTgId, txId, codeOrUtr] = parts;
      await db.ref(`users/${targetTgId}/transactions/${txId}`).update({ status: "PAID", codeOrUtr });
      await tgApi("sendMessage", {
        chat_id: targetTgId,
        parse_mode: "HTML",
        text: `✅ <b>PAYOUT DELIVERED!</b>\n🧾 Bill: <code>${txId}</code>\n🔑 Code/UTR: <code>${codeOrUtr}</code>\nTap transaction in Wallet for Zigzag Receipt!`
      });
      await tgApi("sendMessage", { chat_id: ADMIN_CHAT_ID, text: `✅ Updated & sent to ${targetTgId}` });
      return res.status(200).send("OK");
    }

    if (update.message?.text?.startsWith("/win") && String(update.message.chat.id) === String(ADMIN_CHAT_ID)) {
      const parts = update.message.text.trim().split(/\s+/);
      if (parts.length < 4) {
        await tgApi("sendMessage", { chat_id: ADMIN_CHAT_ID, text: "⚠️ Format: /win <tgId> <kills> <rewardGems>" });
        return res.status(200).send("OK");
      }
      const [, targetTgId, killsStr, gemsStr] = parts;
      const kills = parseInt(killsStr, 10) || 0;
      const rewardGems = parseInt(gemsStr, 10) || 0;

      const snap = await db.ref(`users/${targetTgId}`).once("value");
      if (snap.exists()) {
        const u = snap.val();
        await db.ref(`users/${targetTgId}`).update({
          matches: (u.matches || 0) + 1,
          kills: (u.kills || 0) + kills,
          gems: (u.gems || 0) + rewardGems,
          gemsWon: (u.gemsWon || 0) + rewardGems
        });
        await tgApi("sendMessage", { chat_id: targetTgId, text: `🏆 Match Result: +1 Match, +${kills} Kills, +${rewardGems} Gems 💎!` });
        await tgApi("sendMessage", { chat_id: ADMIN_CHAT_ID, text: `✅ Stats updated for ${targetTgId}` });
      }
      return res.status(200).send("OK");
    }

    if (update.callback_query) {
      const cq = update.callback_query;
      if (String(cq.from.id) !== String(ADMIN_CHAT_ID)) return res.status(200).send("Unauthorized");

      const data = cq.data;
      if (data.startsWith("approve_simple_")) {
        const id = data.replace("approve_simple_", "");
        await db.ref(`users/${id}`).update({ status: "approved", blueTick: false });
        await tgApi("editMessageText", { chat_id: ADMIN_CHAT_ID, message_id: cq.message.message_id, text: cq.message.text + "\n\n✅ APPROVED" });
            if (update.callback_query) {
      const cq = update.callback_query;
      if (String(cq.from.id) !== String(ADMIN_CHAT_ID)) return res.status(200).send("Unauthorized");

      const data = cq.data;
      if (data.startsWith("approve_simple_")) {
        const id = data.replace("approve_simple_", "");
        await db.ref(`users/${id}`).update({ status: "approved", blueTick: false });
        await tgApi("editMessageText", {
          chat_id: ADMIN_CHAT_ID,
          message_id: cq.message.message_id,
          text: cq.message.text + "\n\n✅ APPROVED (Simple)"
        });
        await tgApi("sendMessage", {
          chat_id: id,
          text: "✅ Your FF UID is Approved! Open TOURNEX ESPORTS to play."
        });
      } else if (data.startsWith("approve_tick_")) {
        const id = data.replace("approve_tick_", "");
        await db.ref(`users/${id}`).update({ status: "approved", blueTick: true });
        await tgApi("editMessageText", {
          chat_id: ADMIN_CHAT_ID,
          message_id: cq.message.message_id,
          text: cq.message.text + "\n\n☑️ APPROVED + BLUE TICK ✓"
        });
        await tgApi("sendMessage", {
          chat_id: id,
          text: "☑️ Approved with Blue Tick ✓! Open TOURNEX ESPORTS to play."
        });
      } else if (data.startsWith("reject_")) {
        const id = data.replace("reject_", "");
        await db.ref(`users/${id}`).update({ status: "rejected", blueTick: false });
        await tgApi("editMessageText", {
          chat_id: ADMIN_CHAT_ID,
          message_id: cq.message.message_id,
          text: cq.message.text + "\n\n❌ REJECTED"
        });
        await tgApi("sendMessage", {
          chat_id: id,
          text: "❌ UID Rejected (Below Lvl 40 or Invalid UID)."
        });
      }
      await tgApi("answerCallbackQuery", { callback_query_id: cq.id });
    }

    return res.status(200).send("OK");
  } catch (e) {
    console.error(e);
    return res.status(200).send("OK");
  }
};
  

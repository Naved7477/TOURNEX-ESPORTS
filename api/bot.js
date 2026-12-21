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

              // 1. Cashfree Order Creation (starter10 | weekly20 | monthly50)
    if (body.action === "create_cashfree_order") {
      const { tgId, ign, packType, amount, gems } = body;
      const orderId = "TX_" + Date.now();

      await db.ref(`pending_orders/${orderId}`).set({
        tgId: String(tgId),
        ign: ign || "Player",
        packType: packType || "starter10",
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
        const { tgId, ign, packType, amount, gems } = orderSnap.val();
        await db.ref(`pending_orders/${orderId}`).update({ status: "PAID", utr });

        const userSnap = await db.ref(`users/${tgId}`).once("value");
        const u = userSnap.exists() ? userSnap.val() : {};
        const updates = { gems: (u.gems || 0) + Number(gems) };
        const todayIst = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

        let packTitle = "1,000 Starter Gems Pack";
        if (packType === "weekly20") {
          packTitle = "Weekly PRO Pass (7 Days)";
          updates.passType = "weekly";
          updates.passExpiry = Date.now() + 7 * 86400000;
          updates.lastCreditedIst = todayIst;
          updates.equippedBadge = "pro";
          updates["badges/pro"] = true;
        } else if (packType === "monthly50") {
          packTitle = "Monthly Gold Pass (30 Days)";
          updates.passType = "monthly";
          updates.passExpiry = Date.now() + 30 * 86400000;
          updates.lastCreditedIst = todayIst;
          updates.equippedBadge = "gold";
          updates["badges/gold"] = true;
        }

        await db.ref(`users/${tgId}`).update(updates);

        const revSnap = await db.ref("stats/tournex_deposit_total").once("value");
        await db.ref("stats/tournex_deposit_total").set((revSnap.exists() ? Number(revSnap.val()) : 0) + Number(amount));

        const now = new Date();
        const txId = "DEP" + Math.floor(10000 + Math.random() * 90000);
        await db.ref(`users/${tgId}/transactions/${txId}`).set({
          id: txId,
          title: packTitle,
          sub: "Tap for Zigzag Receipt",
          displayAmt: `₹${amount}.00`,
          date: now.toLocaleDateString("en-GB"),
          time: now.toTimeString().slice(0, 5) + " hrs",
          item: packTitle,
          itemAmt: `₹${amount}.00`,
          fee: "₹0.00 (FREE)",
          total: `₹${amount}.00`,
          status: "PAID",
          codeOrUtr: String(utr)
        });

        await tgApi("sendMessage", {
          chat_id: tgId,
          text: `💎 ${packTitle} Activated! +${gems} Instant Gems added to your TOURNEX ESPORTS wallet.`
        });
        await tgApi("sendMessage", {
          chat_id: ADMIN_CHAT_ID,
          parse_mode: "HTML",
          text: `💰 <b>TOURNEX PACK SOLD</b>\n👤 ${ign} (<code>${tgId}</code>)\n📦 ${packTitle} (₹${amount})\n🔢 UTR: <code>${utr}</code>`
        });
      }
      return res.status(200).json({ ok: true });
    }
    

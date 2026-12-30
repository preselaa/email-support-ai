// DEMO data only. Every name, email and order here is made up. It never mixes with real emails:
// the demo runs entirely in the browser (js/demo.js) and never touches the database.
window.SUPPORT_DATA = (() => {
  const CATEGORIES = [
    { id: 'tracking', action: null,  name: 'Where is my order', icon: 'truck', color: '#3b82f6', mode: 'draft',
      rule: 'Look up the order in Shopify and tracking in ParcelPanel. Give the status, carrier link and ETA. Delivery is 3–5 business days, ships within 24 hours.',
      example: 'Hi {first_name},\n\nGreat news, your order #{order} is on its way! It\'s currently {status} and should arrive by {eta}.\n\nTrack it here: {tracking_url}\n\nPresela Support' },
    { id: 'cancel_vip', action: 'Cancel VIP membership in Reign',  name: 'Cancel VIP', icon: 'crown', color: '#a855f7', mode: 'draft',
      rule: 'Cancel immediately in Reign. No retention offers. Confirm the cancel and say no more charges will happen. Never stall: a slow cancel becomes a chargeback.',
      example: 'Hi {first_name},\n\nYour VIP membership has been cancelled. You won\'t be charged again.\n\nIf you have any other questions, just reply here.\n\nPresela Support' },
    { id: 'unknown_charge', action: null,  name: 'What is this charge', icon: 'credit-card', color: '#f59e0b', mode: 'draft',
      rule: 'They only asked what a charge is. Explain it (membership, amount, date). Do not cancel or refund. Offer to cancel if they want.',
      example: 'Hi {first_name},\n\nThank you for reaching out. I understand why an unexpected charge would be concerning.\n\nI\'ve reviewed your account and the {amount} charge on {date} is for your VIP membership, which was joined with your original order.\n\nIf you\'d rather not continue, just tell me and I\'ll cancel it right away so there are no further charges.\n\nPresela Support' },
    { id: 'never_signed_up', action: null,  name: '"I never signed up"', icon: 'user-x', color: '#f59e0b', mode: 'draft',
      rule: 'Calm and factual. State only what the records verify. Never claim an email or sign-up the data does not show. Offer to cancel. Escalate if the records do not show a clear sign-up.',
      example: 'Hi {first_name},\n\nThank you for reaching out, and I understand your concern. I\'ve reviewed your account to clarify what happened.\n\nThe VIP membership was added to your order on {date}.\n\nIf you don\'t want to remain a member, I can cancel it right now so there are no further charges.\n\nPresela Support' },
    { id: 'multi_refund', action: 'Cancel membership + refund last charge',  name: 'Refund my previous charges', icon: 'banknote', color: '#06b6d4', mode: 'draft',
      rule: 'Cancel, then refund only the most recent charge as goodwill. If they push again, escalate with a suggested larger or partial refund.',
      example: 'Hi {first_name},\n\nYour membership is now cancelled, so there will be no further charges. The earlier billing cycles have passed, but as a gesture of goodwill I\'m refunding your most recent payment of {amount}.\n\nPresela Support' },
    { id: 'refund', action: 'Refund through Reign',  name: 'Refund / return', icon: 'rotate-ccw', color: '#06b6d4', mode: 'draft',
      rule: '30-day money back guarantee. Auto-approve under the refund limit. Ask for a photo only if damaged. Over the limit goes to a human.',
      example: 'Hi {first_name},\n\nNo problem at all. I\'ve processed a refund of {amount} to your original payment method. It should show in 5–10 business days.\n\nPresela Support' },
    { id: 'damaged', action: 'Send free replacement',  name: 'Damaged / wrong item', icon: 'package-x', color: '#ef4444', mode: 'draft',
      rule: 'Apologize, ask for a photo, then offer a free replacement or full refund.',
      example: 'Hi {first_name},\n\nSo sorry about that! Could you send a quick photo of the item? As soon as we get it, we\'ll send a free replacement or a full refund, your choice.\n\nPresela Support' },
    { id: 'product_q', action: null,  name: 'Product question', icon: 'help-circle', color: '#22c55e', mode: 'draft',
      rule: 'Answer from the product page and FAQ only. Never make up specs.',
      example: 'Hi {first_name},\n\nGreat question! {answer}\n\nPresela Support' },
    { id: 'chargeback', action: 'Full refund to stop dispute',  name: 'Chargeback / bank / fraud threat', icon: 'shield-alert', color: '#ef4444', mode: 'human',
      rule: 'Always escalate to a human. Send phone alert. Offer an immediate refund to prevent the dispute.',
      example: 'Hi {first_name},\n\nI\'m sorry for the trouble. I\'ve issued a full refund of {amount} right now so you don\'t need to contact your bank. You\'ll see it in 5–10 business days.\n\nPresela Support' },
    { id: 'address', action: 'Update shipping address in Shopify',  name: 'Change address', icon: 'map-pin', color: '#3b82f6', mode: 'draft',
      rule: 'If not yet fulfilled, update in Shopify. If shipped, explain it can\'t be changed and give tracking.',
      example: 'Hi {first_name},\n\nDone! I\'ve updated your shipping address to:\n{address}\n\nPresela Support' },
  ];

  const PRODUCTS = ['2027 Tired Women Calendar', 'Magnetic Pickup Tool', 'Christian Color Mug', 'Squirrel Dog Toy', 'Pendant Neck Relaxer', 'Batana Oil', 'Middle Finger Keychain', 'Barn Door Floor Guide', 'Seed Calendar', 'Cat Toy Mat'];
  const FIRST = ['Sarah', 'Linda', 'Karen', 'Mike', 'Donna', 'James', 'Patricia', 'Robert', 'Debbie', 'Jennifer', 'Tom', 'Barbara', 'Susan', 'Gary', 'Nancy', 'Brenda', 'Carol', 'Steve', 'Lisa', 'Paul'];
  const LAST = ['M.', 'Johnson', 'Smith', 'Williams', 'Brown', 'Davis', 'Miller', 'Wilson', 'Moore', 'Taylor', 'Anderson', 'Thomas', 'Jackson', 'White', 'Harris'];
  const SUBJECTS = {
    tracking: ['Where is my order?', 'Order not here yet', 'Tracking not updating', 'When will it arrive??', 'Still waiting on my package'],
    cancel_vip: ['Cancel my membership', 'Please cancel VIP', 'Stop charging me', 'Unsubscribe from VIP', 'How do I cancel?'],
    never_signed_up: ['I never signed up for this', 'I didn\'t agree to a membership', 'Nobody told me about this'],
    multi_refund: ['Refund my last 3 charges', 'I want all my money back', 'Refund every payment'],
    unknown_charge: ['What is this $39.99 charge?', 'I didn\'t authorize this', 'Charge on my card', 'Why was I charged again'],
    refund: ['I want a refund', 'Return request', 'Not what I expected', 'Can I return this?'],
    damaged: ['Item arrived broken', 'Wrong item received', 'Damaged in shipping', 'Missing a piece'],
    product_q: ['Does it come in red?', 'Is this a good gift?', 'How do I charge it?', 'What size is it?'],
    chargeback: ['I\'m calling my bank', 'Disputing this charge', 'This is a scam, filing chargeback'],
    address: ['Wrong address!', 'Need to change shipping address', 'I moved, update address'],
  };
  const BODIES = {
    tracking: 'Hi, I ordered over a week ago and still haven\'t gotten anything. Can you tell me where it is?',
    cancel_vip: 'I don\'t want this membership. Please cancel it and don\'t charge me again.',
    never_signed_up: 'I only bought one thing. I never agreed to any membership and I want to know why I was charged.',
    multi_refund: 'You have charged me three months in a row. I want all of it refunded.',
    unknown_charge: 'I see a charge on my card from Presela that I don\'t recognize. What is this for?',
    refund: 'Hi, the product isn\'t really what I expected. Can I get my money back?',
    damaged: 'My order showed up today and it\'s broken. Very disappointed.',
    product_q: 'Hi! Quick question before I buy another one for my sister.',
    chargeback: 'If I don\'t get my money back today I\'m disputing with my bank.',
    address: 'I put the wrong address on my order, can you fix it before it ships?',
  };

  const rand = (a) => a[Math.floor(Math.random() * a.length)];
  const COLORS = ['#3b82f6', '#a855f7', '#22c55e', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899', '#8b5cf6'];
  const weights = { tracking: 38, cancel_vip: 16, unknown_charge: 8, never_signed_up: 4, multi_refund: 3, refund: 9, damaged: 6, product_q: 12, chargeback: 3, address: 6 };
  function pickCat() {
    const total = Object.values(weights).reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (const [k, w] of Object.entries(weights)) { if ((r -= w) < 0) return k; }
    return 'tracking';
  }

  let ticketSeq = 1;
  function makeTicket(minutesAgo = 0) {
    const cat = pickCat();
    const first = rand(FIRST), last = rand(LAST);
    const order = 1000 + Math.floor(Math.random() * 900);
    const product = rand(PRODUCTS);
    const c = CATEGORIES.find(x => x.id === cat);
    const status = minutesAgo < 600 ? (c.mode === 'human' ? 'escalated' : 'pending') : (Math.random() < .85 ? 'resolved' : 'pending');
    const conf = c.mode === 'human' ? 0.4 + Math.random() * .2 : 0.82 + Math.random() * .17;
    const amount = (9.95 + Math.floor(Math.random() * 3) * 5).toFixed(2);
    const reply = c.example
      .replaceAll('{first_name}', first).replaceAll('{order}', order).replaceAll('{status}', 'in transit')
      .replaceAll('{eta}', 'Dec 24').replaceAll('{tracking_url}', 'track.presela.com/' + order)
      .replaceAll('{amount}', '$' + amount).replaceAll('{date}', 'Dec 18').replaceAll('{description}', 'your VIP membership')
      .replaceAll('{answer}', 'Yes, it makes a great gift and ships in 24 hours.').replaceAll('{address}', '123 Main St, Phoenix AZ');
    const o = {
      id: 'T-' + String(ticketSeq++).padStart(4, '0'),
      customer: { name: `${first} ${last}`, first, email: `${first.toLowerCase()}${Math.floor(Math.random() * 99)}@gmail.com`, color: rand(COLORS) },
      category: cat, subject: rand(SUBJECTS[cat]), body: BODIES[cat], order, product, amount,
      status, confidence: conf, reply, sentiment: cat === 'chargeback' ? 'angry' : Math.random() < .2 ? 'upset' : 'neutral',
      responseSec: 8 + Math.floor(Math.random() * 40),
      time: new Date(Date.now() - minutesAgo * 60000),
      actionDone: false,
    };
    const t0 = Date.now() - minutesAgo * 60000;
    o.thread = [{ from: 'customer', text: o.body, time: new Date(t0) }];
    if (Math.random() < .35) {
      o.thread.unshift({ from: 'customer', text: 'Hi, I placed order #' + order + ' for the ' + product + '. Just checking in.', time: new Date(t0 - 2 * 86400000) },
        { from: 'us', text: 'Hi ' + first + ',\n\nThanks for reaching out! Your order is being prepared and ships within 24 hours.\n\nPresela Support', time: new Date(t0 - 2 * 86400000 + 3600000) });
    }
    if (status === 'resolved') o.thread.push({ from: 'us', text: reply, time: new Date(t0 + 120000) });
    return o;
  }

  const tickets = [];
  for (let i = 0; i < 60; i++) tickets.push(makeTicket(i * 420 + Math.floor(Math.random() * 300)));

  const days = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    const total = 35 + Math.floor(Math.random() * 25) + (13 - i) * 2;
    const manual = Math.max(0, Math.floor(total * (0.12 - (13 - i) * 0.008)));
    days.push({ label: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }), automated: total - manual, manual });
  }

  return { CATEGORIES, PRODUCTS, tickets, days, makeTicket };
})();

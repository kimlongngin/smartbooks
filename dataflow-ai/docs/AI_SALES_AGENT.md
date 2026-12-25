# AI Sales Agent

Status: 2026-12-04. First build: a **text** sales agent (plan phases 1, 2 and 5). Voice, Telegram/Facebook/TikTok
webhooks and BI come later. Subscription module `sales_commerce`.

Sidebar: **Sales & Commerce → AI Sales Agent** (`/app/sales/ai-agent`), right below Sales Inbox.

| Tab | What it is for |
|---|---|
| Overview | turn the agent on/off, choose **Suggest** or **Auto**, numbers for the last 30 days, model status |
| Try the agent | private test chats against the real catalogue; orders and payment links are simulated (`TEST-…`; the pay link opens a read-only preview of the pay page, without a QR) |
| Settings | agent name, tone, business information (delivery, warranty, hours, FAQ), discount limit, orders / pay links on or off, hand-over words, model |
| Activity | every answer with what the agent checked; "Open" jumps to the conversation (`/app/sales-inbox?c=<id>`) |

In **Sales Inbox** each conversation shows an AI panel above the reply box: the draft (Suggest), "Ask AI for a reply",
"Pause AI for this customer", the hand-over banner with "Let AI answer again", and what the agent remembers about the
customer (each fact can be forgotten). AI messages have a purple bubble.

## Modes

- **Suggest** (default for every company): a new customer message produces a draft. A seller edits it and presses
  **Send** (or "Send & create order" when the agent proposed an order and pay link). The order and link are created
  at that moment, as that seller, with that seller's discount limit.
- **Auto**: the agent answers by itself, as `<agent name> (AI)`, without claiming the conversation. It creates the order
  and pay link when the customer confirms. Any hand-over pauses the AI for that customer, sets the conversation back to
  NEW and notifies the team.

Only ADMIN/OWNER change settings. Anyone who can work the inbox can ask, send, discard and pause.

## What the agent can do (tools)

`search_products`, `list_products`, `get_product`, `quote` (totals with a discount), `create_order`,
`send_payment_link`, `check_payment`, `remember_customer`, `handoff_to_human`. Products matching the customer's last
messages are put into the prompt before the model starts; a shop with up to 15 products has its whole catalogue there.

### Product lists, prices and links

The system (not the model) writes product information under the agent's message, from the database:

```
🛍️ Our products
• DHA mile — $25.00 · only 2 left
  https://<web>/p/<product id>
  https://<web>/api/v1/public/commerce/media/<company>/<photo>.jpg
• Arabica 100g — $10.00 · out of stock
  https://<web>/p/<product id>
  https://<web>/api/v1/public/commerce/media/<company>/<photo>.jpg
```

- **"What do you sell?"** ("product list", "មានទំនិញអ្វីខ្លះ", "បញ្ជីផលិតផល", "有什么产品"…): the list (published
  products, in stock first, up to 10, "…and N more") is fetched without waiting for the model; the model only writes
  the first line.
- **Price, link, photo or details** ("send me the link", "សុំមើលរូបភាព", "មើលនៅទីណា?", "看看"): the products matching
  the customer's words; if they name none, the products in the agent's last messages; else the product list. The model
  is told beforehand which products the system attaches.
- **Photos**: each card has the product's main photo (`imageUrl`); when the customer asks for pictures, up to 4
  (main photo + `galleryUrls`). The Try tab and Sales Inbox show them as pictures; the text keeps their web addresses,
  so they must be reachable from the internet (`PUBLIC_WEB_URL`) for real customers.
- **A product the reply names**: its card, unless the customer saw it in the previous message.
- Names are shown in Khmer (`nameKm`) for Khmer conversations. Links open the public product page (`/p/:id`), where the
  customer can see photos and order. Stock shows "in stock", "only N left" (5 or fewer) or "out of stock".
- Khmer and Chinese have no spaces between words, so the search also looks for product names inside the sentence.

Orders go through the normal sales order service: stock is deducted, the invoice and ledger entries are created, the
conversation becomes WON. The seller on the order is the person who sent the draft, else the conversation owner, else
`<agent name> (AI)`. Tax is 0% on agent orders (same as a quick order without tax).

### Orders when the model does not call the tools

Small models often say "your order is confirmed" without calling `create_order`. So when the agent's last message was an
order summary (one product named, a total, a question or a request for name/phone) and the customer answers with
"yes" or their contact details, **the system creates the order itself** through `create_order` (same checks: stock,
phone, one open order), then adds the KHQR link; the model only writes the thank-you. Conditions:

- the stated total is exactly price × quantity (no discount, no delivery fee, one product); otherwise the model handles it;
- a phone number from this message, an earlier one, or the conversation;
- not "no / wait / change / cancel / មិន / 不".

Name, phone and address are read from the customer's message ("My name is Mana, Address: …, Tel: 010334090",
"ឈ្មោះ … លេខ …").

## Rules enforced in code (not only in the prompt)

- **Payment**: only the Bakong check on the `/pay/<token>` page marks an order PAID. The agent's `check_payment` only
  reads the status. A reply that says the payment was received (English, Khmer or Chinese) is blocked unless
  `check_payment` returned PAID in the same answer: one rewrite, then a person takes over.
- **Prices**: every amount in a reply must appear in the catalogue entries, tool results or the conversation, or be an
  exact multiple (×2 to ×20) of a real price. An unknown amount gets one rewrite, then a person takes over.
- **Orders and links**: a reply that says an order was placed or a link is attached when none was created gets one
  rewrite (with the instruction to call the tools), then a person takes over. Placeholder links (`[KHQR Payment Link]`)
  and any URL the model writes are removed; the order number and pay link are added by the system under the message.
  A newly created order always gets its pay link (when pay links are on), even if the model forgets to ask for it.
- **create_order** refuses: no `customer_confirmed=true`, no phone number, not enough stock, products of another
  company, a discount above the cap, a second open order in the same conversation.
- **Discount cap** = the lower of the agent setting and the company's seller limit (Settings → discounts; 10% unless
  changed).
- **Hand-over words** (refund, complaint, broken, real person, ខូច, 退款… plus the company's own list) skip the model
  and go straight to a person.
- **Products**: model numbers and codes in a reply ("A200", "256GB", "i7", "ID 001") and, in Khmer or Chinese replies,
  English product words must appear in the shop's data. An invented product gets one rewrite; then a fixed sentence
  with the real list (when the customer asked for the list) or a person takes over. Lines that copy the system's
  product/order/pay-link format are removed from the model's text.
- **Language**: the reply must be in the language of the customer's latest message (short messages such as "ok" use the
  one before). Sentences in another script are removed (the model sometimes drifts into Chinese); a reply with nothing
  left, in another language, or repeating an earlier message gets one rewrite, then a fixed sentence with the product
  cards or a person.
- One answer at a time per conversation; a newer customer message makes the agent answer again and older drafts are
  marked SUPERSEDED. A seller's send is atomic (a second click gets 409).

## Setup

```bash
brew install ollama          # or the Linux installer on the GPU server
ollama serve                 # keep running
ollama pull qwen2.5:7b       # about 4.7 GB
```

Environment (see `.env.example`):

| Variable | Default | |
|---|---|---|
| `AI_AGENT_OLLAMA_URL` | `http://127.0.0.1:11434` | Ollama server |
| `AI_AGENT_MODEL` | `qwen2.5:7b` | default model; each company can choose another installed model |
| `AI_AGENT_TIMEOUT_MS` | `120000` | one answer, all rounds |
| `AI_AGENT_CONCURRENCY` | `1` | answers running at the same time per API process |
| `AI_AGENT_CONTEXT_TOKENS` | `8192` | model context size |

The first answer after Ollama starts takes ~30 s (model load); then 5–15 s per answer on an Apple-silicon Mac.

## Limits of this build

- **Khmer quality with qwen2.5:7b is poor** (grammar and word choice); prices and products stay correct because of the
  checks above. Keep Khmer-speaking shops on **Suggest** and try a larger multilingual model (e.g. Qwen3 14B/32B on the
  RTX 3090) by changing the model name in Settings once it is pulled.
- The 7B model does not always call tools when it should; the checks stop false claims, but some confirmations need a
  second message or a seller.
- Replies are stored in the Sales Inbox only: nothing is pushed to Facebook/Telegram/TikTok yet (no live channel
  connection in the app).
- No voice (Faster-Whisper / VoxCPM2), no vector search (BGE-M3/pgvector) yet: product search uses the database search.

## Code

| Part | File |
|---|---|
| Agent, tools, checks | `apps/api/src/lib/aiSalesAgent.ts` |
| API (`/api/v1/sales/ai/*`) | `apps/api/src/routes/aiSalesAgent.ts` |
| Inbox hooks (`onInbound`, `sendConversationReply`, `loadTimeline`) | `apps/api/src/lib/salesInboxEngine.ts` |
| Tables (`ai_sales_agent_settings`, `ai_sales_turns`, `ai_customer_memories`, `ai_test_chats`) | migration `20261205010000_ai_sales_agent` |
| Page | `apps/web/src/pages/commerce/AiSalesAgentPage.tsx` |
| Inbox panel | `apps/web/src/components/commerce/AiAssist.tsx` |
| Tests (fake model server) | `tests/integration/ai-sales-agent.test.ts` |

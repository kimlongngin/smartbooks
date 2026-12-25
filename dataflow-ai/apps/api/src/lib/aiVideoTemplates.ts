import type { FlowEdge, FlowNode } from './aiVideoFlowService';

/**
 * Ready-made AI Video Flow templates for promoting stock products on Facebook, TikTok and Telegram.
 * Each template marks the media nodes that take a product (in order); when the owner picks products, those
 * nodes get the product photo, and the prompts get the product name and price.
 */

export type SocialTarget = 'TIKTOK' | 'FACEBOOK_PAGE' | 'TELEGRAM_CHANNEL';

export interface TemplateProduct {
  id: string;
  name: string;
  nameKm: string | null;
  price: number;
  discount: number;
  currency: string;
  imageUrl: string | null;
}

export interface VideoTemplateMeta {
  key: string;
  name: string;
  nameKm: string;
  description: string;
  descriptionKm: string;
  category: 'Showcase' | 'Sale' | 'Story' | 'Fashion' | 'Food' | 'Collection';
  icon: string;
  aspectRatio: '9:16' | '16:9';
  platforms: SocialTarget[];
  /** How many stock products the template is built for (the first is required to make sense). */
  productSlots: number;
  productSlotLabels: string[];
}

interface TemplateDef extends VideoTemplateMeta {
  build: () => { nodes: FlowNode[]; edges: FlowEdge[]; productNodeIds: string[] };
}

const IMG = 'gemini-nano-banana-2.1';
const VID = 'gemini-omni-1.2-flash';

const src = (id: string, title: string, x: number, y: number): FlowNode => ({ id, type: 'MEDIA_SOURCE', title, x, y, status: 'IDLE' });
const img = (id: string, title: string, x: number, y: number, prompt: string, aspectRatio: '9:16' | '16:9' | '1:1' = '9:16'): FlowNode => ({
  id,
  type: 'IMAGE_GEN',
  title,
  x,
  y,
  model: IMG,
  aspectRatio,
  prompt,
  status: 'IDLE',
});
const vid = (
  id: string,
  title: string,
  x: number,
  y: number,
  prompt: string,
  opts: { aspectRatio?: '9:16' | '16:9'; duration?: number; task?: FlowNode['videoTask'] } = {},
): FlowNode => ({
  id,
  type: 'VIDEO_GEN',
  title,
  x,
  y,
  model: VID,
  aspectRatio: opts.aspectRatio ?? '9:16',
  duration: opts.duration ?? 8,
  resolution: '720p',
  videoTask: opts.task ?? 'image_to_video',
  prompt,
  status: 'IDLE',
});
const stitch = (id: string, x: number, y: number, aspectRatio: '9:16' | '16:9' = '9:16'): FlowNode => ({
  id,
  type: 'STITCH',
  title: 'Final Video (FFmpeg)',
  x,
  y,
  aspectRatio,
  status: 'IDLE',
});
let edgeSeq = 0;
const e = (source: string, target: string, role: FlowEdge['role'] = 'ref'): FlowEdge => ({ id: `e${++edgeSeq}`, source, target, role });

const ALL: SocialTarget[] = ['TIKTOK', 'FACEBOOK_PAGE', 'TELEGRAM_CHANNEL'];

const TEMPLATES: TemplateDef[] = [
  // ───────── The original three ─────────
  {
    key: 'CUSTOM',
    name: 'Quick Product Promo',
    nameKm: 'វីដេអូផ្សព្វផ្សាយទំនិញរហ័ស',
    description: 'Product photo → studio keyframe → smooth 6-second promo clip.',
    descriptionKm: 'រូបទំនិញ → រូបស្ទូឌីយោ → វីដេអូផ្សព្វផ្សាយ ៦ វិនាទី។',
    category: 'Showcase',
    icon: 'bolt',
    aspectRatio: '9:16',
    platforms: ALL,
    productSlots: 1,
    productSlotLabels: ['Product'],
    build: () => ({
      nodes: [
        src('src-1', 'Media 1 · Product Photo', 40, 120),
        img('img-1', 'Studio Product Keyframe', 420, 120, 'Commercial studio lifestyle photography of {{p1}} from Media 1 on a clean sunlit marble countertop with soft shadows, ultra sharp, 9:16 vertical.'),
        vid('vid-1', 'Product Promo Clip', 820, 120, 'Slow cinematic dolly-in camera movement around {{p1}} with gentle natural light shimmer and subtle studio ambience.', { duration: 6 }),
      ],
      edges: [e('src-1', 'img-1'), e('img-1', 'vid-1', 'first_frame')],
      productNodeIds: ['src-1'],
    }),
  },
  {
    key: 'OUTFIT_SPIN',
    name: 'Fashion Multi-Outfit Spin Reel',
    nameKm: 'វីដេអូម៉ូដសម្លៀកបំពាក់ ៣ ឈុត',
    description: 'Model + studio + 3 outfits from stock → matching keyframes → spin transitions → one reel.',
    descriptionKm: 'តួអង្គ + ស្ទូឌីយោ + សម្លៀកបំពាក់ ៣ ឈុតពីស្តុក → វីដេអូបង្វិលប្តូរឈុត។',
    category: 'Fashion',
    icon: 'checkroom',
    aspectRatio: '9:16',
    platforms: ['TIKTOK', 'FACEBOOK_PAGE'],
    productSlots: 3,
    productSlotLabels: ['Outfit 1', 'Outfit 2', 'Outfit 3'],
    build: () => ({
      nodes: [
        src('src-model', 'Media 1 · Model Photo', 40, 40),
        src('src-bg', 'Media 2 · Boutique Studio', 40, 310),
        src('src-outfit-1', 'Media 3 · Outfit 1 (Product)', 40, 580),
        src('src-outfit-2', 'Media 4 · Outfit 2 (Product)', 40, 850),
        src('src-outfit-3', 'Media 5 · Outfit 3 (Product)', 40, 1120),
        img('img-look-1', 'Keyframe 1 · Look 1', 420, 120, 'Full-body commercial fashion photo of the exact model from Media 1 sitting gracefully on a modern white swivel chair inside the boutique studio from Media 2, wearing the exact outfit from Media 3 ({{p1}}). Soft studio lighting, realistic fabric drape, sharp focus, 9:16 vertical portrait.'),
        img('img-look-2', 'Keyframe 2 · Look 2', 420, 480, 'Full-body commercial fashion photo of the exact same model from Media 1 in the exact same seated pose on the white swivel chair and boutique studio from Media 2, now wearing the outfit from Media 4 ({{p2}}). Identical camera angle, lighting and framing, 9:16 vertical.'),
        img('img-look-3', 'Keyframe 3 · Look 3', 420, 840, 'Full-body commercial fashion photo of the exact same model from Media 1 in the exact same seated pose on the white swivel chair and boutique studio from Media 2, now wearing the outfit from Media 5 ({{p3}}). Identical camera angle, lighting and framing, 9:16 vertical.'),
        vid('vid-trans-1', 'Video 1 · Spin Transition (Look 1 → 2)', 830, 220, 'Smooth fashion reel transition from the first frame to the last frame. The seated model playfully spins 360 degrees in the white swivel chair; mid-spin her outfit seamlessly transforms into the second outfit while the boutique background and camera stay completely steady. Upbeat subtle boutique ambience.', { duration: 6 }),
        vid('vid-trans-2', 'Video 2 · Spin Transition (Look 2 → 3)', 830, 620, 'Smooth fashion reel transition from the first frame to the last frame. The model gently spins in the swivel chair, hair flowing naturally, seamlessly changing into the third outfit as she faces the camera with a warm confident smile. Steady studio camera.', { duration: 6 }),
        stitch('stitch-final', 1240, 420),
      ],
      edges: [
        e('src-model', 'img-look-1'), e('src-bg', 'img-look-1'), e('src-outfit-1', 'img-look-1'),
        e('src-model', 'img-look-2'), e('src-bg', 'img-look-2'), e('src-outfit-2', 'img-look-2'),
        e('src-model', 'img-look-3'), e('src-bg', 'img-look-3'), e('src-outfit-3', 'img-look-3'),
        e('img-look-1', 'vid-trans-1', 'first_frame'), e('img-look-2', 'vid-trans-1', 'last_frame'),
        e('img-look-2', 'vid-trans-2', 'first_frame'), e('img-look-3', 'vid-trans-2', 'last_frame'),
        e('vid-trans-1', 'stitch-final', 'clip'), e('vid-trans-2', 'stitch-final', 'clip'),
      ],
      productNodeIds: ['src-outfit-1', 'src-outfit-2', 'src-outfit-3'],
    }),
  },
  {
    key: 'ASMR_STORYBOARD',
    name: '3×3 ASMR Product Commercial',
    nameKm: 'វីដេអូ ASMR ផ្សព្វផ្សាយទំនិញ',
    description: 'Presenter + product → 9-panel storyboard → calm multi-shot video with satisfying sounds.',
    descriptionKm: 'អ្នកបង្ហាញ + ទំនិញ → ផែនការ ៩ ឈុត → វីដេអូស្ងប់ៗ មានសំឡេង ASMR។',
    category: 'Story',
    icon: 'graphic_eq',
    aspectRatio: '16:9',
    platforms: ['FACEBOOK_PAGE', 'TELEGRAM_CHANNEL'],
    productSlots: 1,
    productSlotLabels: ['Product'],
    build: () => ({
      nodes: [
        src('src-model', 'Media 1 · Character / Presenter', 40, 60),
        src('src-product', 'Media 2 · Product Photo', 40, 360),
        img('img-storyboard', '3×3 ASMR Storyboard Sheet', 450, 200, 'Create a clean 3x3 cinematic commercial storyboard contact sheet (9 distinct frames in a neat grid) featuring the character from Media 1 interacting with {{p1}}, the exact product from Media 2, in a warm sunlit home interior. Include: wide lifestyle shot, close-up hand touching/operating the product, macro detail shot, neat organization/usage shot, and happy smiling reaction shot. Consistent warm natural morning lighting across all 9 panels.', '16:9'),
        vid('vid-asmr', 'ASMR Commercial Video + Audio', 880, 200, 'Produce a cozy, high-end ASMR product commercial for {{p1}} following the scenes in the reference 3x3 storyboard, keeping the exact character and product appearance consistent. Smooth close-up shots of gentle hands using the product with crisp, satisfying realistic ASMR sound effects (soft clicks, gentle placement, subtle cozy room tone, no harsh voiceover). Warm morning sunlight, shallow depth of field.', { aspectRatio: '16:9', duration: 10, task: 'reference_to_video' }),
      ],
      edges: [e('src-model', 'img-storyboard'), e('src-product', 'img-storyboard'), e('src-model', 'vid-asmr'), e('src-product', 'vid-asmr'), e('img-storyboard', 'vid-asmr')],
      productNodeIds: ['src-product'],
    }),
  },

  // ───────── New: made for social selling ─────────
  {
    key: 'PRODUCT_360',
    name: '360° Product Showcase',
    nameKm: 'បង្ហាញទំនិញ ៣៦០°',
    description: 'The product turns slowly on a clean turntable so buyers see every side. Great first post for a new item.',
    descriptionKm: 'ទំនិញបង្វិលយឺតៗលើតុបង្វិល ឲ្យអ្នកទិញឃើញគ្រប់ជ្រុង។ ល្អសម្រាប់ទំនិញថ្មី។',
    category: 'Showcase',
    icon: '360',
    aspectRatio: '9:16',
    platforms: ALL,
    productSlots: 1,
    productSlotLabels: ['Product'],
    build: () => ({
      nodes: [
        src('src-p1', 'Product', 40, 120),
        img('img-hero', 'Hero Shot on Turntable', 420, 120, 'Premium e-commerce hero photo of {{p1}} (the exact product from Media 1, same shape, colors, logo and label) standing on a round matte turntable, seamless soft gradient backdrop, rim light outlining the edges, gentle reflection below, ultra sharp, centered, 9:16 vertical.'),
        vid('vid-orbit', '360° Orbit Video', 830, 120, 'The turntable rotates smoothly a full 360 degrees so every side of {{p1}} is visible; the product shape, colors and label stay exactly the same. Soft studio light glints across the surface. Calm modern background music, no voice.', { duration: 8 }),
      ],
      edges: [e('src-p1', 'img-hero'), e('img-hero', 'vid-orbit', 'first_frame')],
      productNodeIds: ['src-p1'],
    }),
  },
  {
    key: 'FLASH_SALE',
    name: 'Flash Sale Price Drop',
    nameKm: 'លក់បញ្ចុះតម្លៃពិសេស',
    description: 'Bold sale poster with the product and its real price, then a punchy zoom with confetti. Made for promotions.',
    descriptionKm: 'ផ្ទាំងបញ្ចុះតម្លៃជាមួយទំនិញ និងតម្លៃពិត រួចពង្រីកមានក្រដាសពណ៌។ សម្រាប់ប្រូម៉ូសិន។',
    category: 'Sale',
    icon: 'local_offer',
    aspectRatio: '9:16',
    platforms: ALL,
    productSlots: 1,
    productSlotLabels: ['Product on sale'],
    build: () => ({
      nodes: [
        src('src-p1', 'Product on sale', 40, 120),
        img('img-poster', 'Sale Poster', 420, 120, 'Eye-catching vertical flash-sale poster: {{p1}} (exact product from Media 1) large in the center on a vivid red-to-orange burst background, big bold headline text "FLASH SALE", {{p1priceText}}, small "{{brand}}" logo text at the bottom. Clean modern Cambodian retail ad style, high contrast, 9:16.'),
        vid('vid-sale', 'Sale Video', 830, 120, 'Energetic sale reel: quick zoom-in on the product, the price tag pulses, colorful confetti bursts and light streaks sweep across; keep all text and the product unchanged. Upbeat percussion and a cash-register "ching" sound.', { duration: 6 }),
      ],
      edges: [e('src-p1', 'img-poster'), e('img-poster', 'vid-sale', 'first_frame')],
      productNodeIds: ['src-p1'],
    }),
  },
  {
    key: 'UNBOXING',
    name: 'Unboxing Reveal',
    nameKm: 'បើកប្រអប់បង្ហាញទំនិញ',
    description: 'A gift box on the table opens to reveal the product. Builds excitement for gifts and new arrivals.',
    descriptionKm: 'ប្រអប់កាដូលើតុបើកឡើងបង្ហាញទំនិញ។ បង្កើតភាពរំភើបសម្រាប់កាដូ និងទំនិញថ្មី។',
    category: 'Story',
    icon: 'redeem',
    aspectRatio: '9:16',
    platforms: ['TIKTOK', 'FACEBOOK_PAGE'],
    productSlots: 1,
    productSlotLabels: ['Product'],
    build: () => ({
      nodes: [
        src('src-p1', 'Product', 40, 200),
        img('img-closed', 'Closed Box', 420, 40, 'Top-down lifestyle photo of an elegant closed kraft gift box tied with a ribbon on a cozy wooden table, soft daylight, a pair of hands about to open it, "{{brand}}" printed small on the lid, 9:16 vertical.'),
        img('img-open', 'Product Revealed', 420, 400, 'Same wooden table, same camera angle and lighting: the gift box is now open with tissue paper folded back, revealing {{p1}} (exact product from Media 1) nestled inside, hands presenting it, warm happy mood, 9:16 vertical.'),
        vid('vid-unbox', 'Unboxing Video', 830, 220, 'Satisfying unboxing from the first frame to the last frame: hands untie the ribbon, lift the lid and fold back tissue paper to reveal the product. Crisp paper rustle and ribbon sounds, soft cheerful music.', { duration: 8 }),
      ],
      edges: [e('src-p1', 'img-open'), e('img-closed', 'vid-unbox', 'first_frame'), e('img-open', 'vid-unbox', 'last_frame')],
      productNodeIds: ['src-p1'],
    }),
  },
  {
    key: 'PROBLEM_SOLUTION',
    name: 'Problem → Solution',
    nameKm: 'បញ្ហា → ដំណោះស្រាយ',
    description: 'Shows an everyday problem, then the same person happy with the product. The classic ad that converts.',
    descriptionKm: 'បង្ហាញបញ្ហាប្រចាំថ្ងៃ រួចមនុស្សដដែលសប្បាយចិត្តជាមួយទំនិញ។ ការផ្សាយពាណិជ្ជកម្មដែលលក់ដាច់។',
    category: 'Story',
    icon: 'lightbulb',
    aspectRatio: '9:16',
    platforms: ALL,
    productSlots: 1,
    productSlotLabels: ['Product'],
    build: () => ({
      nodes: [
        src('src-p1', 'Product', 40, 200),
        img('img-problem', 'Before · The Problem', 420, 40, 'Relatable lifestyle photo of a young Southeast Asian person at home looking frustrated by the everyday problem that {{p1}} solves, muted cooler colors, natural candid moment, 9:16 vertical. Do not show the product.'),
        img('img-solution', 'After · With the Product', 420, 400, 'The exact same person and room as the problem scene, now smiling and relieved while using {{p1}} (exact product from Media 1), bright warm colors, clean and tidy, 9:16 vertical.'),
        vid('vid-ps', 'Before → After Video', 830, 220, 'Short story from the first frame to the last frame: the frustrated person picks up the product, the scene brightens with a smooth transition, and they end smiling at the camera. Light upbeat music, a soft "whoosh" on the transition.', { duration: 8 }),
      ],
      edges: [e('src-p1', 'img-solution'), e('img-problem', 'vid-ps', 'first_frame'), e('img-solution', 'vid-ps', 'last_frame')],
      productNodeIds: ['src-p1'],
    }),
  },
  {
    key: 'UGC_REVIEW',
    name: 'Customer Review (Selfie Style)',
    nameKm: 'អតិថិជនណែនាំទំនិញ (ស្តាយសែលហ្វី)',
    description: 'A friendly person shows the product to the phone camera like a real customer review. Feels natural on TikTok.',
    descriptionKm: 'មនុស្សរួសរាយបង្ហាញទំនិញទៅកាមេរ៉ាទូរស័ព្ទ ដូចអតិថិជនពិតណែនាំ។ សមនឹង TikTok។',
    category: 'Story',
    icon: 'reviews',
    aspectRatio: '9:16',
    platforms: ['TIKTOK', 'FACEBOOK_PAGE'],
    productSlots: 1,
    productSlotLabels: ['Product'],
    build: () => ({
      nodes: [
        src('src-p1', 'Product', 40, 60),
        src('src-presenter', 'Presenter (optional photo)', 40, 360),
        vid('vid-ugc', 'Selfie Review Video', 450, 200, 'Handheld vertical selfie-style video: a friendly young Cambodian person (like the presenter photo if given) holds {{p1}} (exact product from Media 1, unchanged) close to the phone camera, turns it to show details, nods and gives a thumbs up with a genuine smile. Natural home daylight, authentic social media feel, cheerful background music, no readable text.', { duration: 10, task: 'reference_to_video' }),
      ],
      edges: [e('src-p1', 'vid-ugc'), e('src-presenter', 'vid-ugc')],
      productNodeIds: ['src-p1'],
    }),
  },
  {
    key: 'NEW_ARRIVALS',
    name: 'New Arrivals (3 Products)',
    nameKm: 'ទំនិញមកដល់ថ្មី (៣ មុខ)',
    description: 'Three products from stock in one matching set, joined with smooth slide transitions into one video.',
    descriptionKm: 'ទំនិញ ៣ មុខពីស្តុកក្នុងឈុតដូចគ្នា ភ្ជាប់ដោយការប្តូររលូនជាវីដេអូតែមួយ។',
    category: 'Collection',
    icon: 'new_releases',
    aspectRatio: '9:16',
    platforms: ALL,
    productSlots: 3,
    productSlotLabels: ['Product 1', 'Product 2', 'Product 3'],
    build: () => {
      const scene = 'on a pastel podium in a bright minimal shop display with soft shadows, small "NEW" tag, same backdrop, camera angle and lighting as the other two shots, 9:16 vertical.';
      return {
        nodes: [
          src('src-p1', 'Product 1', 40, 40),
          src('src-p2', 'Product 2', 40, 360),
          src('src-p3', 'Product 3', 40, 680),
          img('img-1', 'Shot 1', 420, 40, `{{p1}} (exact product from the reference photo) ${scene}`),
          img('img-2', 'Shot 2', 420, 360, `{{p2}} (exact product from the reference photo) ${scene}`),
          img('img-3', 'Shot 3', 420, 680, `{{p3}} (exact product from the reference photo) ${scene}`),
          vid('vid-12', 'Slide 1 → 2', 830, 200, 'Smooth slide transition from the first product on its podium to the second product on the same podium, camera glides sideways, products stay exactly as shown. Bright pop music.', { duration: 5 }),
          vid('vid-23', 'Slide 2 → 3', 830, 520, 'Smooth slide transition from the second product to the third product on the same podium, camera glides sideways, products stay exactly as shown. Bright pop music.', { duration: 5 }),
          stitch('stitch-final', 1240, 360),
        ],
        edges: [
          e('src-p1', 'img-1'), e('src-p2', 'img-2'), e('src-p3', 'img-3'),
          e('img-1', 'vid-12', 'first_frame'), e('img-2', 'vid-12', 'last_frame'),
          e('img-2', 'vid-23', 'first_frame'), e('img-3', 'vid-23', 'last_frame'),
          e('vid-12', 'stitch-final', 'clip'), e('vid-23', 'stitch-final', 'clip'),
        ],
        productNodeIds: ['src-p1', 'src-p2', 'src-p3'],
      };
    },
  },
  {
    key: 'FOOD_SIZZLE',
    name: 'Food & Drink Sizzle',
    nameKm: 'ម្ហូប និងភេសជ្ជៈ គួរឲ្យចង់ញ៉ាំ',
    description: 'Mouth-watering close-up with steam, a slow pour or sizzle. For restaurants, cafés and drinks.',
    descriptionKm: 'រូបជិតគួរឲ្យចង់ញ៉ាំ មានចំហាយ ការចាក់យឺតៗ ឬសំឡេងចៀន។ សម្រាប់ភោជនីយដ្ឋាន កាហ្វេ និងភេសជ្ជៈ។',
    category: 'Food',
    icon: 'restaurant',
    aspectRatio: '9:16',
    platforms: ALL,
    productSlots: 1,
    productSlotLabels: ['Dish or drink'],
    build: () => ({
      nodes: [
        src('src-p1', 'Dish or drink', 40, 120),
        img('img-macro', 'Appetizing Close-up', 420, 120, 'Mouth-watering food photography close-up of {{p1}} (exactly as in Media 1) on a rustic table, warm backlight, glistening texture, fresh garnish, shallow depth of field, 9:16 vertical.'),
        vid('vid-sizzle', 'Sizzle Video', 830, 120, 'Slow-motion close-up: gentle steam rises (or a slow pour / fizz for drinks), light glistens on the surface, the camera slowly pushes in. Crisp sizzling or pouring sounds with soft café ambience.', { duration: 6 }),
      ],
      edges: [e('src-p1', 'img-macro'), e('img-macro', 'vid-sizzle', 'first_frame')],
      productNodeIds: ['src-p1'],
    }),
  },
  {
    key: 'BANNER_LANDSCAPE',
    name: 'Facebook / Telegram Banner (Landscape)',
    nameKm: 'ផ្ទាំងផ្សព្វផ្សាយ Facebook / Telegram (ផ្តេក)',
    description: 'Wide ad with the product, name, price and your brand, gently animated. Fits feeds and channel posts.',
    descriptionKm: 'ផ្ទាំងផ្តេកមានទំនិញ ឈ្មោះ តម្លៃ និងម៉ាករបស់អ្នក មានចលនាស្រាលៗ។ សមនឹង Feed និងឆានែល។',
    category: 'Sale',
    icon: 'panorama',
    aspectRatio: '16:9',
    platforms: ['FACEBOOK_PAGE', 'TELEGRAM_CHANNEL'],
    productSlots: 1,
    productSlotLabels: ['Product'],
    build: () => ({
      nodes: [
        src('src-p1', 'Product', 40, 120),
        img('img-banner', 'Landscape Banner', 420, 120, 'Clean landscape advertising banner: {{p1}} (exact product from Media 1) on the right on a soft gradient background, on the left the product name "{{p1}}" in bold text, {{p1priceText}}, and the brand "{{brand}}" small at the top. Professional retail ad layout, generous white space, 16:9.', '16:9'),
        vid('vid-banner', 'Animated Banner', 830, 120, 'Subtle premium animation of the banner: slow push-in on the product, a soft light sweep across it, text stays perfectly still and readable. Gentle corporate background music.', { aspectRatio: '16:9', duration: 6 }),
      ],
      edges: [e('src-p1', 'img-banner'), e('img-banner', 'vid-banner', 'first_frame')],
      productNodeIds: ['src-p1'],
    }),
  },
  {
    key: 'COMBO_DEAL',
    name: 'Combo / Buy Together',
    nameKm: 'ឈុតទិញជាមួយគ្នា (Combo)',
    description: 'Two products shown together as a set, with both prices. Helps sell a second item with the first.',
    descriptionKm: 'ទំនិញ ២ មុខបង្ហាញជាឈុត ជាមួយតម្លៃទាំងពីរ។ ជួយលក់ទំនិញទីពីរជាមួយទីមួយ។',
    category: 'Sale',
    icon: 'join_inner',
    aspectRatio: '9:16',
    platforms: ALL,
    productSlots: 2,
    productSlotLabels: ['Main product', 'Add-on product'],
    build: () => ({
      nodes: [
        src('src-p1', 'Main product', 40, 40),
        src('src-p2', 'Add-on product', 40, 360),
        img('img-combo', 'Combo Poster', 420, 200, 'Vertical combo-deal poster: {{p1}} and {{p2}} (exact products from the two reference photos) placed side by side as a set on a clean bright backdrop with a big "+" between them, bold headline "COMBO", small price labels "{{p1price}}" and "{{p2price}}" under each product, "{{brand}}" at the bottom, 9:16.'),
        vid('vid-combo', 'Combo Video', 830, 200, 'The two products slide in from both sides and meet in the middle, a playful bounce, a glowing "+" pops between them; text and products stay unchanged. Upbeat catchy music.', { duration: 6 }),
      ],
      edges: [e('src-p1', 'img-combo'), e('src-p2', 'img-combo'), e('img-combo', 'vid-combo', 'first_frame')],
      productNodeIds: ['src-p1', 'src-p2'],
    }),
  },
];

export const VIDEO_TEMPLATE_KEYS = TEMPLATES.map((t) => t.key) as [string, ...string[]];

export function listVideoTemplates(): VideoTemplateMeta[] {
  return TEMPLATES.map(({ build: _b, ...meta }) => meta);
}

const money = (n: number, c: string) => (c === 'KHR' ? `${Math.round(n).toLocaleString('en-US')}៛` : `$${n.toFixed(2)}`);

/** Builds a template's nodes and fills the product slots and prompt placeholders with the chosen stock products. */
export function buildVideoTemplate(key: string, products: TemplateProduct[], brand: string) {
  const def = TEMPLATES.find((t) => t.key === key) ?? TEMPLATES[0];
  const { nodes, edges, productNodeIds } = def.build();
  const vars: Record<string, string> = { brand };
  for (let i = 0; i < 3; i++) {
    const p = products[i];
    const n = i + 1;
    vars[`p${n}`] = p ? p.name : 'the product';
    vars[`p${n}price`] = p ? money(p.price - p.discount, p.currency) : '';
    vars[`p${n}priceText`] = p
      ? p.discount > 0
        ? `the sale price "${money(p.price - p.discount, p.currency)}" in huge bold numerals with the old price "${money(p.price, p.currency)}" crossed out`
        : `the price "${money(p.price, p.currency)}" in huge bold numerals`
      : 'a bold price tag area';
  }
  const fill = (text: string) => text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? '');
  const filled = nodes.map((node) => {
    const slot = productNodeIds.indexOf(node.id);
    const product = slot >= 0 ? products[slot] : undefined;
    const next: FlowNode = { ...node, ...(node.prompt ? { prompt: fill(node.prompt) } : {}) };
    if (product) {
      next.title = `${def.productSlotLabels[slot] ?? 'Product'} · ${product.name}`;
      next.productId = product.id;
      if (product.imageUrl) {
        next.mediaUrl = product.imageUrl;
        next.mediaMime = /\.png$/i.test(product.imageUrl) ? 'image/png' : 'image/jpeg';
        next.status = 'COMPLETED';
      }
    }
    return next;
  });
  const lead = products[0]?.name;
  return { name: lead ? `${def.name} · ${lead}` : def.name, aspectRatio: def.aspectRatio, nodes: filled, edges, meta: def };
}

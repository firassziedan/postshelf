import type { LABEL_COLORS } from '../../../shared/types.ts';

// What the demo library is made of: made-up accounts, their captions and hashtags, and the labels, folders and notes a
// person might have added. Every account, name and caption here is invented. The usernames all end in `_demo`, to mark
// them as made up (they were not checked against Instagram); places are generic, and no real person or brand is named.

/** What an account posts about; it picks the thumbnail's picture (art.ts) and the labels its posts get. */
export type Theme =
  | 'cooking'
  | 'coffee'
  | 'travel'
  | 'design'
  | 'fitness'
  | 'music'
  | 'architecture'
  | 'photography'
  | 'coding'
  | 'plants';

/** One caption: its text and the hashtags that go with it (without the `#`), which are also appended to the text. */
export type DemoCaption = readonly [text: string, tags: readonly string[]];

export type DemoAccount = {
  username: string;
  name: string;
  theme: Theme;
  /** The share of its posts that are reels (videos); the rest are photos and carousels. */
  reelShare: number;
  isPrivate: boolean;
  /** One post per caption, so the account has as many posts as captions. */
  captions: readonly DemoCaption[];
};

export const DEMO_ACCOUNTS: readonly DemoAccount[] = [
  {
    username: 'sufra_kitchen_demo',
    name: 'مطبخ سفرة',
    theme: 'cooking',
    reelShare: 0.6,
    isPrivate: false,
    captions: [
      ['مجدرة بالبرغل والبصل المقرمش 🧅 أكلة بسيطة ومشبعة، والوصفة كاملة في التعليقات', ['مجدرة', 'طبخ', 'وصفات']],
      ['شوربة عدس على طريقة جدتي: عدس أحمر وكمون وعصرة ليمون في الآخر 🍋', ['شوربة_عدس', 'طبخ_بيتي']],
      ['فطاير سبانخ بعجينة طرية جداً، وسر العجينة ملعقة لبن', ['فطاير', 'معجنات', 'وصفات']],
      ['مقلوبة الدجاج والباذنجان خطوة بخطوة، ولا تنسوا تقلبوها بثقة! 😄', ['مقلوبة', 'طبخ']],
      ['تبولة بالكثير من البقدونس وقليل من البرغل، مثل ما لازم تكون 🌿', ['تبولة', 'سلطات']],
      ['كبسة دجاج بالبهارات المحمصة في البيت', ['كبسة', 'رز', 'طبخ_بيتي']],
      ['حمص بالطحينة ناعم مثل المطاعم: قشّروا الحمص وأضيفوا مكعبات ثلج', ['حمص', 'مقبلات']],
      ['معمول بالتمر للعيد 🌙 الكمية تكفي أربعين حبة', ['معمول', 'حلويات', 'عيد']],
      ['شكشوكة الفطور في مقلاة واحدة 🍳 عشر دقائق فقط', ['شكشوكة', 'فطور']],
      ['فتة حمص بالخبز المحمص والصنوبر', ['فتة', 'فطور', 'وصفات']],
      ['كنافة بالجبنة، والقطر خفيف ومعطر بماء الورد', ['كنافة', 'حلويات']],
      ['ملوخية بالدجاج مع رز بالشعيرية، أكل يوم الجمعة', ['ملوخية', 'طبخ_بيتي']],
    ],
  },
  {
    username: 'pasta_and_pine_demo',
    name: 'Pasta & Pine',
    theme: 'cooking',
    reelShare: 0.5,
    isPrivate: false,
    captions: [
      ['Brown butter gnocchi with crispy sage. 20 minutes, one pan, zero regrets.', ['gnocchi', 'weeknightdinner', 'pasta']],
      ['Sourdough starter, day 7: finally doubling in 6 hours 🍞', ['sourdough', 'baking']],
      ['Lemon ricotta pasta for when the fridge is almost empty', ['pasta', 'easyrecipes']],
      ['The only pie crust ratio you need: 3-2-1. Save this one.', ['baking', 'pie']],
      ['Roasted tomato soup with grilled cheese dippers 🍅', ['soup', 'comfortfood']],
      ['Pistachio cardamom cookies, chewy in the middle', ['cookies', 'baking']],
      ['Meal prep: five lunches from one tray of roasted vegetables', ['mealprep', 'vegetarian']],
      ['Silky pepper-and-cheese pasta without clumps: the trick is the starchy water', ['pasta', 'technique']],
    ],
  },
  {
    username: 'wander_lines_demo',
    name: 'Wander Lines',
    theme: 'travel',
    reelShare: 0.4,
    isPrivate: false,
    captions: [
      ['Sunrise from the ridge after a 4 a.m. start. Worth every step ⛰️', ['hiking', 'sunrise', 'travel']],
      ['Three days in a small coastal town: where to eat, swim and nap', ['travelguide', 'coast']],
      ['Packing list for a carry-on-only week (it all fits!)', ['packinglist', 'carryon']],
      ['Night train, window seat, nowhere to be 🚆', ['slowtravel', 'trains']],
      ['A hidden cove, twenty minutes on foot from the last bus stop', ['beach', 'hiddengems']],
      ['How I plan a whole trip in one evening: a simple template', ['travelplanning', 'tips']],
      ['Old town at blue hour. No filter needed.', ['bluehour', 'citywalk']],
      ['Budget breakdown: 10 days, 2 countries, 1 backpack', ['budgettravel', 'backpacking']],
      ['Ferry day ⛴️ island hopping without a plan', ['islands', 'ferry']],
      ['Lakeside cabin weekend, the slowest 48 hours of the year', ['cabin', 'weekendtrip']],
    ],
  },
  {
    username: 'rihla_notes_demo',
    name: 'دفتر رحلة',
    theme: 'travel',
    reelShare: 0.45,
    isPrivate: false,
    captions: [
      ['شروق الشمس فوق الكثبان 🏜️ أفضل وقت للتصوير قبل الساعة السادسة', ['صحراء', 'سفر', 'تصوير']],
      ['دليل سريع لرحلة ثلاثة أيام في مدينة قديمة: أين تأكل وأين تمشي', ['دليل_سفر', 'سفر']],
      ['قائمة الأغراض لرحلة بحقيبة يد فقط ✈️', ['نصائح_سفر']],
      ['أسواق قديمة ورائحة البهارات… هذا الزقاق لا يظهر على الخرائط', ['أسواق', 'سفر']],
      ['بحر هادئ وقارب صغير، يوم كامل بدون إنترنت 🌊', ['بحر', 'استرخاء']],
      ['كيف أوفّر في تذاكر الطيران: خمس نصائح جربتها بنفسي', ['نصائح_سفر', 'طيران']],
      ['قرية جبلية في الخريف، والألوان هنا لا تُصدّق 🍂', ['جبال', 'خريف']],
      ['رحلة قطار طويلة مع كتاب وشاي، أجمل طريقة للسفر', ['قطار', 'سفر_بطيء']],
      ['خيمة تحت النجوم ✨ أول مرة أشوف درب التبانة بهذا الوضوح', ['تخييم', 'نجوم']],
    ],
  },
  {
    username: 'grid_and_grain_demo',
    name: 'Grid & Grain',
    theme: 'design',
    reelShare: 0.2,
    isPrivate: false,
    captions: [
      ['Type pairing of the week: a chunky grotesk with a soft serif', ['typography', 'designinspo']],
      ['Grid systems explained in six slides', ['graphicdesign', 'grid']],
      ['Poster study: one colour, one shape, one word', ['posterdesign', 'minimal']],
      ['A colour palette pulled from a rainy morning 🌧️', ['colorpalette', 'designinspo']],
      ['Before and after: fixing the hierarchy of a landing page', ['uidesign', 'hierarchy']],
      ['Kerning practice. Can you spot all five fixes?', ['kerning', 'typography']],
      ['Swiss style exercise: twelve layouts, same content', ['swissdesign', 'layout']],
      ['Logo sketches to final mark, for a made-up bakery', ['logodesign', 'process']],
    ],
  },
  {
    username: 'soft_shapes_studio_demo',
    name: 'Soft Shapes Studio',
    theme: 'design',
    reelShare: 0.35,
    isPrivate: false,
    captions: [
      ['Soft shapes, warm palette. A new print series 🟠🟣', ['illustration', 'shapes']],
      ['Process video: from thumbnail sketch to final colours', ['processvideo', 'illustration']],
      ['Five ways to make flat illustrations feel less flat', ['illustrationtips', 'designinspo']],
      ['Sticker sheet doodles from a slow Sunday', ['stickers', 'doodles']],
      ['Gradient study: nine skies, nine moods', ['gradient', 'colour']],
      ['Desk tour: the tools I actually use every day', ['desksetup', 'creativeprocess']],
    ],
  },
  {
    username: 'daily_reps_demo',
    name: 'Daily Reps',
    theme: 'fitness',
    reelShare: 0.75,
    isPrivate: false,
    captions: [
      ['20-minute full body, no equipment. Save it for your busy days 💪', ['homeworkout', 'fullbody']],
      ['Squat form check: three cues that fixed my knees', ['squat', 'formcheck']],
      ['Mobility flow for desk workers (do it at lunch)', ['mobility', 'deskworkers']],
      ['Couch to 5K, week 4: the first run that felt easy 🏃', ['running', 'couchto5k']],
      ['Pull-up progression: from dead hang to five reps', ['pullups', 'calisthenics']],
      ['Core finisher: four moves, forty seconds each', ['core', 'workout']],
      ['Rest day is not a lazy day: a gentle stretching routine', ['restday', 'stretching']],
      ['Kettlebell basics: swing, goblet squat, press', ['kettlebell', 'strength']],
      ['A week of workouts planned on one sticky note 📝', ['workoutplan', 'consistency']],
    ],
  },
  {
    username: 'tamreen_bayti_demo',
    name: 'تمرين بيتي',
    theme: 'fitness',
    reelShare: 0.8,
    isPrivate: true,
    captions: [
      ['تمرين ربع ساعة للجسم كامل بدون أدوات 💪 احفظوه لأيام الزحمة', ['تمارين', 'رياضة_منزلية']],
      ['تمارين إطالة للظهر بعد يوم طويل على المكتب', ['إطالة', 'صحة']],
      ['تحدي ثلاثين يوم بلانك: اليوم الأول عشرون ثانية فقط', ['تحدي', 'بلانك']],
      ['مشي سريع نصف ساعة كل يوم، وهذه النتائج بعد شهر', ['مشي', 'لياقة']],
      ['تمرين للمبتدئين: ثلاث حركات وثلاث جولات', ['مبتدئين', 'تمارين']],
      ['أكل قبل التمرين وبعده: أفكار بسيطة وسريعة', ['تغذية', 'رياضة']],
    ],
  },
  {
    username: 'lofi_rooms_demo',
    name: 'Lo-fi Rooms',
    theme: 'music',
    reelShare: 0.7,
    isPrivate: false,
    captions: [
      ['Rainy window, warm lamp, two hours of lo-fi to study to 🎧', ['lofi', 'studymusic']],
      ['Made this beat from a kettle click and an old piano', ['beatmaking', 'producer']],
      ['A chord progression that sounds like a Sunday morning', ['chords', 'musictheory']],
      ['Bedroom studio on a budget: what I would buy again', ['homestudio', 'musicproduction']],
      ['Sampling vinyl crackle the easy way', ['sampling', 'lofi']],
      ['Late-night synth jam, one take 🌙', ['synth', 'jam']],
      ['Playlist: songs for slow cooking', ['playlist', 'chill']],
    ],
  },
  {
    username: 'oud_sessions_demo',
    name: 'جلسات عود',
    theme: 'music',
    reelShare: 0.8,
    isPrivate: false,
    captions: [
      ['تقسيم على مقام البيات 🎶 تسجيل في جلسة واحدة', ['عود', 'مقامات']],
      ['درس عود للمبتدئين: كيف تمسك الريشة صح', ['تعليم_عود', 'موسيقى']],
      ['مقام الصبا في دقيقة: لماذا يبدو حزيناً؟', ['مقامات', 'موسيقى_عربية']],
      ['جلسة مسائية مع العود والإيقاع على السطح 🌙', ['جلسة', 'عود']],
      ['تمرين يومي عشر دقائق لسرعة الأصابع', ['تمارين_عود', 'موسيقى']],
    ],
  },
  {
    username: 'concrete_poems_demo',
    name: 'Concrete Poems',
    theme: 'architecture',
    reelShare: 0.2,
    isPrivate: false,
    captions: [
      ['Brutalism in the morning light: concrete never looked this soft', ['brutalism', 'architecture']],
      ['Courtyard houses, and why they stay cool without air conditioning', ['courtyard', 'passivedesign']],
      ['Staircase study 🌀 spirals, shadows, repetition', ['stairs', 'architecturephotography']],
      ['Mashrabiya patterns: shade, privacy and light in one screen', ['mashrabiya', 'architecture']],
      ['Small apartment, big window: a 38 m² floor plan', ['floorplan', 'smallspaces']],
      ['Arches through the ages, in seven slides', ['arches', 'architecturehistory']],
      ['Facade rhythm: windows as a musical score', ['facade', 'minimalism']],
      ['A library interior with timber slats and skylights 📚', ['interiors', 'timber']],
    ],
  },
  {
    username: 'light_meter_demo',
    name: 'Light Meter',
    theme: 'photography',
    reelShare: 0.4,
    isPrivate: false,
    captions: [
      ['Golden hour cheat sheet: the settings I start with every time', ['photographytips', 'goldenhour']],
      ['Phone photography: five composition tricks that just work 📱', ['mobilephotography', 'composition']],
      ['Shooting through glass for dreamy reflections', ['reflections', 'creativephotography']],
      ['Film and digital: same scene, same afternoon', ['filmphotography', 'comparison']],
      ['Street photography etiquette, a short guide', ['streetphotography', 'tips']],
      ['Night long exposure on a cheap tripod 🌃', ['longexposure', 'nightphotography']],
      ['How I edit: a light, warm look in four steps', ['photoediting', 'workflow']],
    ],
  },
  {
    username: 'tiny_commits_demo',
    name: 'Tiny Commits',
    theme: 'coding',
    reelShare: 0.45,
    isPrivate: false,
    captions: [
      ['git tip: `git switch -` jumps back to the branch you were just on', ['git', 'codingtips']],
      ['Stop writing nested ifs: return early ✨', ['cleancode', 'programming']],
      ['SQL: an index on (a, b) also helps queries that filter on a alone', ['sql', 'database']],
      ['The debugging checklist I keep on a sticky note 🐛', ['debugging', 'developer']],
      ['TypeScript: `satisfies` checks a value and keeps its literal types', ['typescript', 'webdev']],
      ['Write the test name first. The code gets clearer.', ['testing', 'tdd']],
      ['Three regexes you will actually reuse: trim, slug, tag', ['regex', 'codingtips']],
      ['Keyboard shortcuts that save me an hour a week ⌨️', ['productivity', 'editor']],
      ['Read error messages from the bottom up. Seriously.', ['debugging', 'beginners']],
    ],
  },
  {
    username: 'css_crumbs_demo',
    name: 'CSS Crumbs',
    theme: 'coding',
    reelShare: 0.3,
    isPrivate: false,
    captions: [
      ['CSS grid in 60 seconds: repeat(auto-fill, minmax(12rem, 1fr))', ['css', 'webdev']],
      ['Logical properties make right-to-left layouts free: margin-inline-start', ['css', 'rtl']],
      ['The :has() selector, four real use cases', ['css', 'frontend']],
      ['Container queries: cards that adapt to their column', ['containerqueries', 'css']],
      ['Dark mode with one custom property and color-scheme', ['darkmode', 'css']],
      ['Focus rings that do not annoy mouse users: :focus-visible', ['accessibility', 'css']],
    ],
  },
  {
    username: 'green_corner_demo',
    name: 'Green Corner',
    theme: 'plants',
    reelShare: 0.4,
    isPrivate: true,
    captions: [
      ['Propagating a trailing vine in water: week 3 roots 🌱', ['plants', 'propagation']],
      ['Balcony herb garden: what grew and what did not', ['herbs', 'balconygarden']],
      ['A big leaf unfurling, time-lapse', ['houseplants', 'timelapse']],
      ['Repotting without the mess: newspaper and a spoon', ['repotting', 'plantcare']],
      ['Low-light plants for a north-facing room', ['lowlightplants', 'indoorgarden']],
    ],
  },
  {
    username: 'qahwa_corner_demo',
    name: 'ركن القهوة',
    theme: 'coffee',
    reelShare: 0.5,
    isPrivate: false,
    captions: [
      ['قهوة عربية بالهيل والزعفران ☕ الطريقة كاملة', ['قهوة_عربية', 'ضيافة']],
      ['Pour-over ratio I always come back to: 1:16, three minutes', ['pourover', 'coffee']],
      ['دلة جديدة وتحميص خفيف… رائحة الصباح', ['قهوة', 'صباح']],
      ['Latte art practice, day 12. The heart is almost a heart 🤍', ['latteart', 'coffee']],
      ['تمر وقهوة: أجمل ثنائي لاستقبال الضيوف', ['قهوة', 'تمر']],
    ],
  },
];

type LabelColor = (typeof LABEL_COLORS)[number];

/** The labels, and the themes whose posts get them (each such post with probability `share`). */
export const DEMO_LABELS: readonly { name: string; color: LabelColor; themes: readonly Theme[]; share: number }[] = [
  { name: 'Recipes', color: '#ef4444', themes: ['cooking', 'coffee'], share: 0.75 },
  { name: 'Travel ideas', color: '#3b82f6', themes: ['travel'], share: 0.7 },
  { name: 'Design inspo', color: '#8b5cf6', themes: ['design', 'architecture', 'photography'], share: 0.6 },
  { name: 'Workouts', color: '#22c55e', themes: ['fitness'], share: 0.7 },
  { name: 'Learn to code', color: '#f59e0b', themes: ['coding'], share: 0.7 },
  { name: 'للتجربة', color: '#ec4899', themes: ['cooking', 'coffee', 'fitness', 'plants'], share: 0.25 },
];

/**
 * The folders, in sidebar order, and which posts go in them: posts of these themes (and kinds, when given), each with
 * probability `share`.
 */
export const DEMO_FOLDERS: readonly {
  name: string;
  emoji: string;
  themes: readonly Theme[] | 'any';
  reelsOnly: boolean;
  share: number;
}[] = [
  { name: 'Watch later', emoji: '🍿', themes: 'any', reelsOnly: true, share: 0.18 },
  { name: 'Weekend trip', emoji: '🧳', themes: ['travel'], reelsOnly: false, share: 0.4 },
  { name: 'Kitchen projects', emoji: '🍳', themes: ['cooking', 'coffee'], reelsOnly: false, share: 0.35 },
  { name: 'Studio setup', emoji: '🎛️', themes: ['music', 'photography', 'design'], reelsOnly: false, share: 0.25 },
];

/** Notes on a few posts, by account and caption (its index in the account's captions). */
export const DEMO_NOTES: readonly { username: string; caption: number; note: string }[] = [
  { username: 'sufra_kitchen_demo', caption: 0, note: 'جربتها يوم الجمعة 👌 زيدوا البصل وخففوا الملح' },
  { username: 'sufra_kitchen_demo', caption: 7, note: 'للعيد: اشتري تمر عجوة ومعمول قوالب' },
  { username: 'pasta_and_pine_demo', caption: 1, note: 'Feed the starter at 9 pm, bake the next morning.' },
  { username: 'pasta_and_pine_demo', caption: 3, note: '3 flour : 2 butter : 1 water, by weight. Keep everything cold.' },
  { username: 'wander_lines_demo', caption: 2, note: 'For the spring trip. Check the airline bag size first.' },
  { username: 'wander_lines_demo', caption: 7, note: 'Compare with our own budget spreadsheet.' },
  { username: 'rihla_notes_demo', caption: 5, note: 'النصيحة الثالثة مهمة: الحجز يوم الثلاثاء' },
  { username: 'grid_and_grain_demo', caption: 1, note: 'Use this for the portfolio redesign.' },
  { username: 'daily_reps_demo', caption: 0, note: 'Monday, Wednesday, Friday. 3 rounds.' },
  { username: 'tamreen_bayti_demo', caption: 2, note: 'بدأت التحدي ✅ اليوم الخامس' },
  { username: 'lofi_rooms_demo', caption: 2, note: 'Try it in a minor key too.' },
  { username: 'concrete_poems_demo', caption: 4, note: 'Window seat idea for the living room.' },
  { username: 'light_meter_demo', caption: 0, note: 'f/8, 1/250 s, ISO 100 as a starting point.' },
  { username: 'tiny_commits_demo', caption: 2, note: 'Share with the team: our report query needs this.' },
  { username: 'css_crumbs_demo', caption: 1, note: 'Use logical properties everywhere in the new stylesheet.' },
  { username: 'qahwa_corner_demo', caption: 0, note: 'ملعقة هيل لكل دلة، والزعفران في الآخر' },
];

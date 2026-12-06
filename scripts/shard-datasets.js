// =============================================================
// Lossless Dataset Sharding & O(1) Byte-Offset Indexer
// Preserves 100% of master datasets (600 Dialect + 100 Culture + 9 Languages).
// Generates:
//  1. data/shards/dialect/index.json        (~15 KB instant path metadata)
//  2. data/shards/dialect/byte-offsets.json (~2 KB O(1) fs.readSync offsets into dialect_lessons_600.json)
//  3. data/shards/dialect/{lang}/unit-01..40.json (per-unit x per-language Edge CDN shards)
//  4. data/shards/culture/{lang}.json       (per-language Culture shards + precomputed prerequisites)
// =============================================================
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const SHARDS_DIR = path.join(DATA_DIR, 'shards');
const LANGUAGES = ['en', 'ar', 'fr', 'am', 'so', 'ti', 'sw', 'ha', 'om'];
const UNIT_SIZE = 15;

function ensureDir(dir) {
    fs.mkdirSync(dir, { recursive: true });
}

function padUnit(unit) {
    return String(unit).padStart(2, '0');
}

function projectDialectWord(word, lang) {
    const base = {
        word: word.word,
        pronunciation: word.pronunciation,
        example: word.example,
        category: word.category,
        level: word.level,
    };
    if (lang === 'en') {
        base.english = word.english;
        base.example_english = word.example_english;
    } else if (lang === 'ar') {
        base.meaning = word.meaning;
        // Keep `english` so Arabic quiz option lookup (`candidate.english === option`) stays 100% lossless
        base.english = word.english;
    } else {
        base[`meaning_${lang}`] = word[`meaning_${lang}`];
        base[`example_${lang}`] = word[`example_${lang}`];
    }
    return base;
}

function projectDialectQuestion(q, lang, arLookups) {
    if (lang === 'en') {
        return {
            question_en: q.question_en,
            options: q.options,
            answer: q.answer,
            explanation: q.explanation,
            explanation_en: q.explanation_en,
        };
    }
    if (lang === 'ar') {
        const displayOptions = q.options_ar || (q.options || []).map(option => {
            if (/[\u0600-\u06FF]/.test(option)) return option;
            return arLookups?.englishToArabic.get(option) || '\u063a\u064a\u0631 \u0645\u062a\u0627\u062d';
        });
        let matchedWord = arLookups?.wordByArabic.get(q.options?.[q.answer]);
        if (!matchedWord && q.question && arLookups?.allWords) {
            matchedWord = arLookups.allWords.find(w => q.question.includes(`'${w.word}'`));
        }
        const displayExplanation = matchedWord
            ? `\u0639\u0628\u0627\u0631\u0629 '${matchedWord.word}' \u062a\u0639\u0646\u064a: '${matchedWord.meaning}' (\u0627\u0644\u0646\u0637\u0642: ${matchedWord.pronunciation}).`
            : (q.explanation || '').replace(/\([^)]*\)/g, '').replace(/\u0628\u0627\u0644\u0625\u0646\u062c\u0644\u064a\u0632\u064a:\s*'[^']*'/g, '');
        return {
            question: q.question,
            options: q.options,
            options_ar: displayOptions,
            answer: q.answer,
            explanation: q.explanation,
            explanation_ar: displayExplanation,
        };
    }
    return {
        answer: q.answer,
        [`question_${lang}`]: q[`question_${lang}`],
        [`options_${lang}`]: q[`options_${lang}`],
        [`explanation_${lang}`]: q[`explanation_${lang}`],
    };
}

function projectDialectLesson(lesson, lang, arLookups) {
    return {
        id: lesson.id,
        title_ar: lesson.title_ar,
        title_en: lesson.title_en,
        ...(lesson.review ? { review: true } : {}),
        words: (lesson.words || []).map(w => projectDialectWord(w, lang)),
        questions: (lesson.questions || []).map(q => projectDialectQuestion(q, lang, arLookups)),
    };
}

/**
 * Scans the raw Buffer of `dialect_lessons_600.json` to find exact UTF-8 byte
 * boundaries `[startByte, byteLength]` for every lesson object `{ "id": ... }`,
 * then groups them into 40 contiguous 15-lesson unit byte ranges so the server
 * can read any 9-language unit in O(1) via `fs.readSync` without parsing 44 MB.
 */
function buildDialectUnitByteOffsets(rawBuffer, totalUnits, unitSize) {
    // Locate `"lessons"` array opening `[`
    const marker = Buffer.from('"lessons"');
    const markerPos = rawBuffer.indexOf(marker);
    if (markerPos === -1) throw new Error('Could not locate "lessons" key in dialect_lessons_600.json');

    let pos = markerPos + marker.length;
    while (pos < rawBuffer.length && rawBuffer[pos] !== 0x5b /* '[' */) pos++;
    if (pos >= rawBuffer.length) throw new Error('Could not locate "[" of lessons array');
    pos++; // step inside '['

    const lessonSpans = [];
    let depth = 0;
    let inString = false;
    let escaped = false;
    let objStart = -1;

    for (let i = pos; i < rawBuffer.length; i++) {
        const b = rawBuffer[i];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (b === 0x5c /* '\\' */) {
                escaped = true;
            } else if (b === 0x22 /* '"' */) {
                inString = false;
            }
            continue;
        }
        if (b === 0x22 /* '"' */) {
            inString = true;
        } else if (b === 0x7b /* '{' */) {
            if (depth === 0) objStart = i;
            depth++;
        } else if (b === 0x7d /* '}' */) {
            depth--;
            if (depth === 0 && objStart !== -1) {
                lessonSpans.push([objStart, i + 1]);
                objStart = -1;
            }
        } else if (b === 0x5d /* ']' */ && depth === 0) {
            break;
        }
    }

    if (lessonSpans.length !== 600) {
        throw new Error(`Expected 600 lesson byte spans, found ${lessonSpans.length}`);
    }

    const unitOffsets = {};
    for (let u = 1; u <= totalUnits; u++) {
        const firstIdx = (u - 1) * unitSize;
        const lastIdx = Math.min(lessonSpans.length - 1, u * unitSize - 1);
        const startByte = lessonSpans[firstIdx][0];
        const endByte = lessonSpans[lastIdx][1];
        unitOffsets[u] = [startByte, endByte - startByte];
    }
    return unitOffsets;
}

function projectCultureLesson(lesson, lang) {
    const base = { id: lesson.id };
    if (lang === 'en') {
        base.title_en = lesson.title_en;
        base.category_en = lesson.category_en;
        base.story_en = lesson.story_en;
        base.practice_test = (lesson.practice_test || []).map(q => ({
            answer: q.answer,
            question: q.question,
            options: q.options,
            explanation: q.explanation,
            question_en: q.question_en,
            options_en: q.options_en,
            explanation_en: q.explanation_en,
        }));
    } else if (lang === 'ar') {
        base.title_ar = lesson.title_ar;
        base.category_ar = lesson.category_ar;
        base.story_ar = lesson.story_ar;
        base.practice_test = (lesson.practice_test || []).map(q => ({
            answer: q.answer,
            question: q.question,
            options: q.options,
            explanation: q.explanation,
        }));
    } else {
        base[`title_${lang}`] = lesson[`title_${lang}`];
        base[`category_${lang}`] = lesson[`category_${lang}`];
        base[`story_${lang}`] = lesson[`story_${lang}`];
        base.practice_test = (lesson.practice_test || []).map(q => ({
            answer: q.answer,
            [`question_${lang}`]: q[`question_${lang}`],
            [`options_${lang}`]: q[`options_${lang}`],
            [`explanation_${lang}`]: q[`explanation_${lang}`],
        }));
    }
    return base;
}

function main() {
    const t0 = Date.now();
    const dialectPath = path.join(DATA_DIR, 'dialect_lessons_600.json');
    const culturePath = path.join(DATA_DIR, 'culture_lessons_100.json');

    const rawDialectBuf = fs.readFileSync(dialectPath);
    const dialectData = JSON.parse(rawDialectBuf.toString('utf8'));
    const dialectLessons = dialectData.lessons;
    const totalLessons = dialectLessons.length;
    const totalUnits = Math.ceil(totalLessons / UNIT_SIZE);

    const dialectShardRoot = path.join(SHARDS_DIR, 'dialect');
    ensureDir(dialectShardRoot);

    // 1. Tiny instant index metadata
    const indexPayload = {
        total: totalLessons,
        unitSize: UNIT_SIZE,
        units: totalUnits,
        lessons: dialectLessons.map(l => ({
            id: l.id,
            title_ar: l.title_ar,
            title_en: l.title_en,
        })),
    };
    fs.writeFileSync(path.join(dialectShardRoot, 'index.json'), JSON.stringify(indexPayload));

    // 2. O(1) Byte-Range Offset Index for 9-language server slices
    const unitOffsets = buildDialectUnitByteOffsets(rawDialectBuf, totalUnits, UNIT_SIZE);
    fs.writeFileSync(
        path.join(dialectShardRoot, 'byte-offsets.json'),
        JSON.stringify({ total: totalLessons, unitSize: UNIT_SIZE, units: totalUnits, offsets: unitOffsets })
    );

    // 3. Per-Language x Per-Unit Static Edge Shards (9 x 40 = 360 compact shards)
    const phrasesPath = path.join(DATA_DIR, 'phrases_45.json');
    const phrasesList = fs.existsSync(phrasesPath)
        ? (JSON.parse(fs.readFileSync(phrasesPath, 'utf8')).phrases || [])
        : [];
    const englishToArabic = new Map();
    const wordByArabic = new Map();
    const allWords = [];
    for (const lesson of dialectLessons) {
        for (const w of lesson.words || []) {
            allWords.push(w);
            if (w.english && w.meaning && !englishToArabic.has(w.english)) {
                englishToArabic.set(w.english, w.meaning);
            }
            if (w.word && !wordByArabic.has(w.word)) {
                wordByArabic.set(w.word, w);
            }
        }
    }
    for (const p of phrasesList) {
        if (p.en && p.eg && !englishToArabic.has(p.en)) {
            englishToArabic.set(p.en, p.eg);
        }
    }
    const arLookups = { englishToArabic, wordByArabic, allWords };

    for (const lang of LANGUAGES) {
        const langDir = path.join(dialectShardRoot, lang);
        ensureDir(langDir);
        for (let u = 1; u <= totalUnits; u++) {
            const slice = dialectLessons.slice((u - 1) * UNIT_SIZE, u * UNIT_SIZE);
            const projected = {
                total: totalLessons,
                unit: u,
                lang,
                lessons: slice.map(l => projectDialectLesson(l, lang, lang === 'ar' ? arLookups : null)),
            };
            fs.writeFileSync(path.join(langDir, `unit-${padUnit(u)}.json`), JSON.stringify(projected));
        }
    }

    // 4. Culture Shards + Precomputed Prerequisites & Review Origins
    const cultureData = JSON.parse(fs.readFileSync(culturePath, 'utf8'));
    const cultureLessons = cultureData.lessons;
    const prerequisites = [];
    const reviewOrigins = [];
    const firstAppearance = new Map();
    let previousCoreLesson = 0;

    for (const lesson of cultureLessons) {
        const practice = lesson.practice_test.map(({ question, options, answer }) => [question, options, answer]);
        const key = JSON.stringify([lesson.story_ar, practice]);
        const original = firstAppearance.get(key);
        prerequisites.push([lesson.id, original || previousCoreLesson]);
        if (original) {
            reviewOrigins.push([lesson.id, original]);
        } else {
            firstAppearance.set(key, lesson.id);
            previousCoreLesson = lesson.id;
        }
    }

    const cultureShardRoot = path.join(SHARDS_DIR, 'culture');
    ensureDir(cultureShardRoot);
    for (const lang of LANGUAGES) {
        const payload = {
            total: cultureLessons.length,
            lang,
            prerequisites,
            reviewOrigins,
            lessons: cultureLessons.map(l => projectCultureLesson(l, lang)),
        };
        fs.writeFileSync(path.join(cultureShardRoot, `${lang}.json`), JSON.stringify(payload));
    }

    console.log(`Shards generated successfully in ${Date.now() - t0}ms:`);
    console.log(` - Dialect index.json: ${(fs.statSync(path.join(dialectShardRoot, 'index.json')).size / 1024).toFixed(1)} KB`);
    console.log(` - Dialect byte-offsets.json: ${(fs.statSync(path.join(dialectShardRoot, 'byte-offsets.json')).size / 1024).toFixed(1)} KB`);
    console.log(` - Sample en/unit-01.json: ${(fs.statSync(path.join(dialectShardRoot, 'en', 'unit-01.json')).size / 1024).toFixed(1)} KB`);
    console.log(` - Sample culture/en.json: ${(fs.statSync(path.join(cultureShardRoot, 'en.json')).size / 1024).toFixed(1)} KB`);
}

main();

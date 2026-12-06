const test = require('node:test');
const assert = require('node:assert/strict');
const { auditTranslationQuality, DIALECT_SAMPLE_IDS, CULTURE_SAMPLE_IDS, LANGUAGES } = require('../scripts/audit_translation_quality');
const dialect = require('../data/dialect_lessons_600.json');
const culture = require('../data/culture_lessons_100.json');
const phrases = require('../data/phrases_45.json');

test('translation quality audit covers required samples and languages', () => {
    const report = auditTranslationQuality();
    assert.deepEqual(report.sample_ids.dialect, DIALECT_SAMPLE_IDS);
    assert.deepEqual(report.sample_ids.culture, CULTURE_SAMPLE_IDS);
    assert.deepEqual(Object.keys(report.languages), LANGUAGES);
    const questionFields = questions => questions.reduce((count, question) => count + 2 + question.options.length, 0);
    const expectedRecords = dialect.lessons.reduce((count, lesson) =>
        count + lesson.words.length * 2 + questionFields(lesson.questions), 0)
        + culture.lessons.reduce((count, lesson) => count + 3 + questionFields(lesson.practice_test), 0)
        + phrases.phrases.length * 3;
    for (const language of LANGUAGES) {
        assert.equal(report.languages[language].records, expectedRecords);
        assert.equal(report.languages[language].failed, 0, `${language} has failed translation fields`);
    }
});

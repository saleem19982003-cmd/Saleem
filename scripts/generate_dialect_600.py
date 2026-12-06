import json
from pathlib import Path
import random

data_dir = Path(__file__).resolve().parents[1] / 'data'

# Load existing entries
base_file = data_dir / "egyptian_dialect_extended_5000.json"
with open(base_file, "r", encoding="utf-8") as f:
    dict_data = json.load(f)
    expressions = dict_data.get("expressions", [])

print(f"Loaded {len(expressions)} base dictionary entries.")

# A partial source dictionary must never overwrite the shipped curriculum.
num_lessons = 600
words_per_lesson = 10
all_words = list({entry["word"].strip(): entry for entry in expressions}.values())
required_words = num_lessons * words_per_lesson
if len(all_words) != required_words:
    raise SystemExit(f"Expected {required_words} distinct vocabulary entries, found {len(all_words)}. No files changed.")

rng = random.Random(600)
lessons = []

for l_id in range(1, num_lessons + 1):
    start_idx = (l_id - 1) * words_per_lesson
    lesson_words = all_words[start_idx : start_idx + words_per_lesson]
    
    # Pre-generate 20 questions for this lesson
    questions = []
    
    # 10 Questions: Egyptian -> English translation
    for w in lesson_words:
        # Pick 3 distractor meanings from other words
        distractors = [other["english"] for other in all_words if other["english"] != w["english"]]
        chosen_distractors = rng.sample(sorted(set(distractors)), 3)
        options = [w["english"]] + chosen_distractors
        rng.shuffle(options)
        correct_idx = options.index(w["english"])
        
        questions.append({
            "question": f"ما معنى الكلمة أو العبارة المصرية: '{w['word']}'؟",
            "question_en": f"What is the meaning of the Egyptian phrase: '{w['word']}'?",
            "options": options,
            "answer": correct_idx,
            "explanation": f"عبارة '{w['word']}' تعني بالإنجليزي: '{w['english']}' (النطق: {w['pronunciation']})."
        })
        
    # 10 Questions: English -> Egyptian phrase lookup
    for w in lesson_words:
        distractors = [other["word"] for other in all_words if other["word"] != w["word"]]
        chosen_distractors = rng.sample(sorted(set(distractors)), 3)
        options = [w["word"]] + chosen_distractors
        rng.shuffle(options)
        correct_idx = options.index(w["word"])
        
        questions.append({
            "question": f"اختر العبارة المصرية المناسبة للترجمة: '{w['english']}'",
            "question_en": f"Select the correct Egyptian Arabic phrase for: '{w['english']}'",
            "options": options,
            "answer": correct_idx,
            "explanation": f"الترجمة الدقيقة لـ '{w['english']}' في العامية المصرية هي: '{w['word']}'."
        })
        
    # Shuffle questions to create an engaging quiz mix
    rng.shuffle(questions)

    category_label = lesson_words[0]["category"].capitalize()
    lessons.append({
        "id": l_id,
        "title_ar": f"الدرس {l_id}: مفردات {category_label} (10 كلمات)",
        "title_en": f"Lesson {l_id}: {category_label} Vocabulary (10 Words)",
        "words": lesson_words,
        "questions": questions
    })

# Save to data/dialect_lessons_600.json
output_file = data_dir / "dialect_lessons_600.json"
with open(output_file, "w", encoding="utf-8") as f:
    json.dump({"lessons": lessons, "total_lessons": len(lessons), "total_words": len(all_words)}, f, ensure_ascii=False, indent=2)

print(f"Successfully generated {output_file} with {len(lessons)} lessons and 6,000 words!")

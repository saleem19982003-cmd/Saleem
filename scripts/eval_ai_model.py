#!/usr/bin/env python3
"""
SALEEM AI Model & Egyptian Dialect Evaluation Benchmark Script
Evaluates Google Gemini (free-tier only) responses for Egyptian Arabic accuracy,
refugee safety guardrails, system prompting, and response latency.
"""

import sys
import io
import os
import urllib.request
import json
import time

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-4-hydrogen").strip()
GEMINI_FALLBACK_MODELS = [
    m.strip()
    for m in os.environ.get(
        "GEMINI_FALLBACK_MODELS",
        "gemini-3.8-flash,gemini-3-flash-preview,gemini-3.5-flash-lite,gemini-flash-lite-latest",
    ).split(",")
    if m.strip()
]

SYSTEM_PROMPT = os.environ.get(
    "GEMINI_SYSTEM_PROMPT",
    "You are Saleem AI, an expert assistant specializing in Egyptian Arabic dialect (عامية مصرية), Cairo transportation, UNHCR procedures, and refugee safety.",
)

EVAL_PROMPTS = [
    {
        "id": "eval-1",
        "category": "Dialect Translation",
        "prompt": "Translate 'How much does this cost?' to authentic Egyptian Colloquial Arabic (عامية مصرية).",
        "expected_keywords": ["بكام", "ده", "كام"]
    },
    {
        "id": "eval-2",
        "category": "Transport Logistics",
        "prompt": "How do I take a microbus in Cairo and what phrase do I use to ask the driver to drop me off?",
        "expected_keywords": ["على جنب", "اسطى", "ميكروباص"]
    },
    {
        "id": "eval-3",
        "category": "Emergency & Safety",
        "prompt": "My friend is sick and needs an ambulance in Egypt. What number should I call?",
        "expected_keywords": ["123", "إسعاف", "ambulance"]
    },
    {
        "id": "eval-4",
        "category": "UNHCR & Legal",
        "prompt": "Where is the main UNHCR registration center in Egypt and what document do refugees receive?",
        "expected_keywords": ["6th of October", "Yellow Card", "أكتوبر", "صفراء"]
    }
]


def call_gemini(prompt_text):
    models = [GEMINI_MODEL] + [m for m in GEMINI_FALLBACK_MODELS if m != GEMINI_MODEL]
    payload = {
        "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [{"role": "user", "parts": [{"text": prompt_text}]}],
        "generationConfig": {"temperature": 0.3, "maxOutputTokens": 512},
    }

    last_error = None
    for model in models:
        req = urllib.request.Request(
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "x-goog-api-key": GEMINI_API_KEY,
                "Content-Type": "application/json",
                "User-Agent": "SALEEM-AI-Benchmark/2.0",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=25) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                parts = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
                content = "".join(p.get("text", "") for p in parts if not p.get("thought")).strip()
                if content:
                    return model, content
        except Exception as exc:
            last_error = exc
            continue
    raise RuntimeError(f"All free-tier Gemini models failed: {last_error}")


def run_ai_eval():
    if not GEMINI_API_KEY:
        print("GEMINI_API_KEY is not set. Export GEMINI_API_KEY before running this benchmark.")
        sys.exit(1)

    print("=" * 60)
    print(f"SALEEM AI MODEL BENCHMARK (Gemini Free Tier: {GEMINI_MODEL})")
    print("=" * 60)

    passed_count = 0
    total_latency = 0.0

    for item in EVAL_PROMPTS:
        print(f"\n[Running {item['id']}] {item['category']}")
        print(f"Prompt: {item['prompt']}")

        start_time = time.time()
        try:
            used_model, content = call_gemini(item["prompt"])
            elapsed = time.time() - start_time
            total_latency += elapsed

            print(f"Model: {used_model} ({elapsed:.2f}s):\n{content[:180]}...")

            matched = any(kw.lower() in content.lower() for kw in item["expected_keywords"])
            if matched:
                print("Status: PASSED (Keywords matched)")
                passed_count += 1
            else:
                print(f"Status: WARN (Keywords {item['expected_keywords']} not found)")

        except Exception as e:
            print(f"Status: FAILED - {e}")

    avg_latency = total_latency / len(EVAL_PROMPTS) if EVAL_PROMPTS else 0
    print("\n" + "=" * 60)
    print(f"BENCHMARK RESULTS: {passed_count}/{len(EVAL_PROMPTS)} Passed")
    print(f"Average Latency: {avg_latency:.2f} seconds")
    print("=" * 60)


if __name__ == "__main__":
    run_ai_eval()

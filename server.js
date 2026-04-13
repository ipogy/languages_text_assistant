const express = require('express');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const fastCsv = require('fast-csv');

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3000;
const CSV_FILE = path.join(__dirname, 'history.csv');
const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-3.1-flash-lite-preview';

app.use(express.json());
app.use(express.static('public'));

// ========== スタイルに応じたプロンプト生成 ==========
function getPrompt(language, mode, customStyle = '') {
    // プリセットスタイルの定義
    const stylePrompts = {
        essay: {
            en: `Generate a formal expository essay.`,
            zh: `生成一篇正式的论说文。`,
            ko: `공식적인 논설문을 생성하세요.`
        },
        novel: {
            en: `Generate a creative short story.`,
            zh: `生成一篇创意短篇小说。`,
            ko: `창의적인 단편 소설을 생성하세요.`
        },
        technical: {
            en: `Generate a technical article with clear explanations.`,
            zh: `生成一篇带有清晰解释的技术文章。`,
            ko: `명확한 설명이 포함된 기술 문서를 생성하세요.`
        },
        diary: {
            en: `Generate a personal diary entry.`,
            zh: `生成一篇个人日记。`,
            ko: `개인 일기 형식으로 생성하세요.`
        },
        letter: {
            en: `Generate a formal letter.`,
            zh: `生成一封正式信件。`,
            ko: `공식 편지 형식으로 생성하세요.`
        },
        news: {
            en: `Generate a news article.`,
            zh: `生成一篇新闻报道。`,
            ko: `뉴스 기사 형식으로 생성하세요.`
        },
        poem: {
            en: `Generate a poem.`,
            zh: `生成一首诗。`,
            ko: `시를 생성하세요.`
        },
        conversation: {
            en: `Generate a dialogue/conversation.`,
            zh: `生成一段对话。`,
            ko: `대화문을 생성하세요.`
        }
    };

    // 言語別の基本指示
    const basePrompts = {
        en: `You are an assistant that creates reading comprehension passages for intermediate learners.
Generate a long passage in English. Include a title and the passage. The passage should be around 500–800 words.
Style: {STYLE}
Output format: first line is the title, then a blank line, then the passage.`,
        zh: `你是一位帮助中级学习者提高阅读理解能力的助手。
请生成一篇中文长文，包含标题和正文。长度约为500～800字。
文体：{STYLE}
输出格式：第一行是标题，空一行，然后是正文。`,
        ko: `당신은 중급 학습자를 위한 독해 지문을 만드는 어시스턴트입니다.
한국어로 긴 글을 생성하세요. 제목과 본문을 포함합니다. 약 500~800단어 정도.
스타일: {STYLE}
출력 형식: 첫 줄은 제목, 빈 줄 하나, 그 다음은 본문.`
    };

    let styleDescription = '';
    if (mode === 'custom') {
        styleDescription = customStyle || '自由なスタイル';
    } else if (stylePrompts[mode]) {
        styleDescription = stylePrompts[mode][language] || stylePrompts[mode].en;
    } else {
        styleDescription = stylePrompts.essay[language] || stylePrompts.essay.en;
    }

    let basePrompt = basePrompts[language] || basePrompts.en;
    basePrompt = basePrompt.replace('{STYLE}', styleDescription);
    
    return basePrompt;
}

// ========== 翻訳関数 ==========
async function translateToJapanese(text, apiKey) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-preview:generateContent?key=${apiKey}`;
    
    const prompt = `Translate the following text into Japanese. Keep the title and structure. Output format: first line is the Japanese title, then a blank line, then the Japanese translation.

Original:
${text}`;

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { 
                    temperature: 0.3,      // 低温で安定した翻訳
                    maxOutputTokens: 1500 
                }
            })
        });

        const contentType = response.headers.get('content-type');
        if (!contentType || !contentType.includes('application/json')) {
            const errorText = await response.text();
            console.error('Translation API non-JSON response:', errorText);
            return { jpTitle: '翻訳エラー', jpContent: '翻訳サービスが一時的に利用できません' };
        }

        const data = await response.json();

        if (!response.ok) {
            console.error('Translation API error:', data);
            return { jpTitle: '翻訳エラー', jpContent: data.error?.message || '翻訳に失敗しました' };
        }

        const translatedText = data.candidates[0]?.content?.parts[0]?.text?.trim();
        if (!translatedText) {
            return { jpTitle: '翻訳エラー', jpContent: '翻訳結果が空です' };
        }
        
        // 翻訳結果からタイトルと本文を分割
        const lines = translatedText.split('\n');
        let jpTitle = lines[0]?.trim() || '';
        const jpContentLines = lines.slice(1).filter(line => line.trim() !== '');
        let jpContent = jpContentLines.join('\n');
        
        return { jpTitle, jpContent };
    } catch (err) {
        console.error('Translation error:', err);
        return { jpTitle: '翻訳エラー', jpContent: `翻訳に失敗しました: ${err.message}` };
    }
}

// ========== CSV 履歴操作 ==========
function readHistory() {
    return new Promise((resolve, reject) => {
        const results = [];
        if (!fs.existsSync(CSV_FILE)) {
            return resolve(results);
        }
        fs.createReadStream(CSV_FILE)
            .pipe(fastCsv.parse({ headers: true }))
            .on('data', (data) => results.push(data))
            .on('end', () => resolve(results))
            .on('error', reject);
    });
}

function writeHistory(records) {
    return new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(CSV_FILE);
        fastCsv.write(records, { headers: true })
            .pipe(ws)
            .on('finish', resolve)
            .on('error', reject);
    });
}

// ========== API エンドポイント ==========

// 履歴一覧取得
app.get('/api/history', async (req, res) => {
    try {
        const history = await readHistory();
        res.json(history);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: '履歴の読み込みに失敗しました' });
    }
});

// 履歴保存
app.post('/api/history', async (req, res) => {
    const { title, content, jpTitle, jpContent, language, mode, style } = req.body;
    if (!title || !content || !language || !mode) {
        return res.status(400).json({ error: '必要なデータが不足しています' });
    }
    try {
        const history = await readHistory();
        const newEntry = {
            id: Date.now().toString(),
            timestamp: new Date().toISOString(),
            language,
            mode,
            style: style || '',
            title,
            content,
            jpTitle: jpTitle || '',
            jpContent: jpContent || ''
        };
        history.push(newEntry);
        await writeHistory(history);
        res.status(201).json(newEntry);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: '履歴の保存に失敗しました' });
    }
});

// 履歴削除（ID指定）
app.delete('/api/history/:id', async (req, res) => {
    const id = req.params.id;
    try {
        let history = await readHistory();
        const newHistory = history.filter(entry => entry.id !== id);
        if (history.length === newHistory.length) {
            return res.status(404).json({ error: '指定されたIDの履歴が見つかりません' });
        }
        await writeHistory(newHistory);
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: '削除に失敗しました' });
    }
});

// 文章生成（原文 + 日本語訳）
app.post('/api/generate', async (req, res) => {
    const { language, mode, model, customStyle, needTranslation = true } = req.body;
    if (!language || !mode) {
        return res.status(400).json({ error: '言語とモードは必須です' });
    }

    const useModel = model || DEFAULT_MODEL;
    const prompt = getPrompt(language, mode, customStyle);
    const apiKey = process.env.GOOGLE_API_KEY;

    if (!apiKey) {
        return res.status(500).json({ error: 'APIキーが設定されていません' });
    }

    const url = `https://generativelanguage.googleapis.com/v1beta/models/${useModel}:generateContent?key=${apiKey}`;

    try {
        // Step 1: 原文生成
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0.7, maxOutputTokens: 1200 }
            })
        });

        const contentType = response.headers.get('content-type');
        if (!contentType || !contentType.includes('application/json')) {
            const text = await response.text();
            console.error('Google API non-JSON response:', text);
            return res.status(response.status).json({ error: `Google API error (${response.status})` });
        }

        const data = await response.json();

        if (!response.ok) {
            console.error('Google API error:', data);
            return res.status(response.status).json({ error: data.error?.message || 'APIエラー' });
        }

        const generatedText = data.candidates[0]?.content?.parts[0]?.text?.trim();
        if (!generatedText) throw new Error('生成されたテキストが空です');

        // タイトルと本文の分割
        const lines = generatedText.split('\n');
        let title = lines[0]?.trim() || '';
        const contentLines = lines.slice(1).filter(line => line.trim() !== '');
        let content = contentLines.join('\n');
        if (!title && content) {
            const firstSentence = content.split(/[.!?。！？]/)[0];
            title = firstSentence.length > 50 ? firstSentence.slice(0, 47) + '...' : firstSentence;
        }

        // Step 2: 日本語訳（必要かつ元の言語が日本語でない場合）
        let translation = { jpTitle: '', jpContent: '' };
        if (needTranslation && language !== 'ja') {
            const fullText = `${title}\n\n${content}`;
            translation = await translateToJapanese(fullText, apiKey);
        } else if (language === 'ja') {
            // 元が日本語の場合は翻訳せず、原文をそのまま日本語として扱う
            translation = { jpTitle: title, jpContent: content };
        }

        res.json({ 
            title, 
            content, 
            jpTitle: translation.jpTitle,
            jpContent: translation.jpContent
        });
    } catch (err) {
        console.error('Server error:', err);
        res.status(500).json({ error: '文章生成に失敗しました: ' + err.message });
    }
});

app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});
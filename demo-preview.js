// =============================================================
// Saleem UI Preview Module (Client-Only, Activated Strictly via ?demo=1)
// Purely in-memory UI preview — NEVER writes to the database and
// NEVER touches real users, real community posts, or admin analytics.
// =============================================================
(function () {
    const params = new URLSearchParams(window.location.search);
    if (params.get('demo') !== '1') return;

    const PERSONAS = [
        { name: 'Amina Hassan', country: 'Sudan', flag: '🇸🇩' },
        { name: 'Youssef Osman', country: 'Sudan', flag: '🇸🇩' },
        { name: 'Dawit Tesfaye', country: 'Eritrea', flag: '🇪🇷' },
        { name: 'Fadumo Abdi', country: 'Somalia', flag: '🇸🇴' },
        { name: 'Mona Khaled', country: 'Syria', flag: '🇸🇾' },
        { name: 'Tariq Mansour', country: 'Syria', flag: '🇸🇾' },
        { name: 'Selamawit Bekele', country: 'Ethiopia', flag: '🇪🇹' },
        { name: 'Hassan El-Amin', country: 'Sudan', flag: '🇸🇩' },
        { name: 'Lina Al-Haddad', country: 'Yemen', flag: '🇾🇪' },
        { name: 'Abdirahman Warsame', country: 'Somalia', flag: '🇸🇴' },
        { name: 'Nadia Deng', country: 'South Sudan', flag: '🇸🇸' },
        { name: 'Biniam Kidane', country: 'Eritrea', flag: '🇪🇷' },
        { name: 'Salma Ibrahim', country: 'Sudan', flag: '🇸🇩' },
        { name: 'Omar Al-Zahrani', country: 'Yemen', flag: '🇾🇪' },
        { name: 'Hawa Mahamat', country: 'Chad', flag: '🇹🇩' },
        { name: 'Elias Tadesse', country: 'Ethiopia', flag: '🇪🇹' },
        { name: 'Zainab Bakr', country: 'Syria', flag: '🇸🇾' },
        { name: 'Musa Garang', country: 'South Sudan', flag: '🇸🇸' },
        { name: 'Chantal Mukamana', country: 'DR Congo', flag: '🇨🇩' },
        { name: 'Kofi Mensah', country: 'Ghana', flag: '🇬🇭' },
        { name: 'Rana Al-Masri', country: 'Syria', flag: '🇸🇾' },
        { name: 'Sami Abdelrahman', country: 'Sudan', flag: '🇸🇩' },
        { name: 'Meron Berhane', country: 'Eritrea', flag: '🇪🇷' },
        { name: 'Ibrahim Bello', country: 'Nigeria', flag: '🇳🇬' },
        { name: 'Halima Yusuf', country: 'Somalia', flag: '🇸🇴' },
        { name: 'Wael Darwish', country: 'Syria', flag: '🇸🇾' },
        { name: 'Tigist Alemu', country: 'Ethiopia', flag: '🇪🇹' },
        { name: 'Deng Kuol', country: 'South Sudan', flag: '🇸🇸' },
        { name: 'Mariam Al-Saeed', country: 'Yemen', flag: '🇾🇪' },
        { name: 'Jean-Luc Kabongo', country: 'DR Congo', flag: '🇨🇩' },
    ];

    const NEIGHBORHOODS = [
        'Maadi', 'Nasr City', '6th of October', 'Faisal', 'Dokki',
        'Ain Shams', 'Heliopolis', 'Haram', 'Hadayek El-Maadi', 'Alexandria (Smouha)',
        'El-Rehab', 'Giza Square', 'Zamalek', 'Shubra', 'Mohandessin',
    ];

    const POST_TEMPLATES = [
        {
            category: 'dialect',
            title: (n) => `Best polite way to ask for directions near ${n}?`,
            body: (n) => `I just moved near ${n} and want to sound natural when asking people where the closest metro or microbus stop is. Should I say "Law samaht, fen el-metro?" or something friendlier?`,
            replies: [
                'Say "Law samaht ya basha / ya madam, aqrab mahattet metro men hena fen?" — Egyptians love when you start with "Law samaht"!',
                'لو سمحت يا أستاذ، أقرب محطة مترو من هنا فين؟ دي أحلى وألطف طريقة والكل هيساعدك على طول.',
            ],
        },
        {
            category: 'dialect',
            title: () => `إزاي أفصل في السعر في السوق بالمصري من غير ما أكون قليل الذوق؟`,
            body: () => `نزلت السوق النهارده وعايز أتعلم جمل خفيفة ولطيفة للفصال مع البياعين في القاهرة. إيه أكتر جمل بتجيب نتيجة وبتخلي الجو ودي؟`,
            replies: [
                'قوله بابتسامة: "آخر كلام كام يا عم الحاج؟ عشان خاطرنا بس!" دايماً بتفتح باب الكلام بلطف.',
                'Try smiling and saying "Akher kalam kam ya basha? Khalliha alayna enaharda!" — works great at fruit and clothing markets.',
            ],
        },
        {
            category: 'housing',
            title: (n) => `Checklist before signing a rental contract (Aqd Igar) in ${n}`,
            body: (n) => `Looking at a 2-bedroom apartment in ${n} this week. What should I double-check in the written lease before paying the security deposit?`,
            replies: [
                'Always check that the landlord ID matches the contract, write the exact deposit amount (Ta’meen), and take photos of electricity/gas/water meters on move-in day.',
                'مهم جداً تكتب في العقد إن التأمين يرجع عند تسليم الشقة وتاخد إيصال مختوم أو موقع لكل شهر إيجار.',
            ],
        },
        {
            category: 'transport',
            title: (n) => `Fastest route from ${n} to 6th of October UNHCR office?`,
            body: (n) => `I have an early morning appointment at 8:00 AM next week. Is it better to take the metro to Giza then microbus to El-Hosary, or go directly by bus?`,
            replies: [
                'Metro to Giza Station then microbus straight to El-Hosary is super reliable and cheap. Leave around 6:30 AM to beat morning traffic!',
                'المترو لمحطة الجيزة وبعدين ميكروباص الحصري أسرع بكتير في الصبح، بس انزل بدري شوية قبل الزحمة.',
            ],
        },
        {
            category: 'health',
            title: (n) => `Pharmacist phrases & affordable clinics around ${n}`,
            body: (n) => `My child has a mild fever and cough. What are the clearest Egyptian Arabic phrases to explain symptoms at a pharmacy in ${n}, and which Caritas/MSF clinics do you recommend?`,
            replies: [
                'At the pharmacy say: "Ibni ando sokhouneyya we koha men embareh — momkin khafed harara monaseb le-senno?" And keep the Caritas Egypt hotline handy for subsidized pediatric visits.',
                'عند الصيدلي قول: "عندي طفل سخن وبيكح، عايز خافض حرارة مناسب لسنه". ولو الحرارة مستمرة روح أقرب عيادة كاريتاس أو مستشفى عام.',
            ],
        },
        {
            category: 'legal',
            title: () => `Comment renouveler la carte jaune UNHCR et le permis de séjour en Égypte ?`,
            body: () => `Bonjour à tous ! Ma carte jaune expire dans deux mois. Est-ce que je dois appeler l'Infoline UNHCR d'abord ou aller directement au bureau de 6 Octobre ?`,
            replies: [
                'Appelle d’abord l’Infoline officielle du UNHCR (02 2739 0400) pour confirmer la date de rendez-vous et garde une copie de ton dossier.',
                'Always check your renewal SMS or call the official UNHCR Infoline before going so you don’t waste a trip.',
            ],
        },
        {
            category: 'education',
            title: (n) => `CRS education grant & community school tips for families in ${n}`,
            body: (n) => `Does anyone know when CRS usually opens the next school grant cycle and which documents we should prepare for our kids in ${n}?`,
            replies: [
                'Keep your valid UNHCR card, birth certificates if available, and previous school transcripts ready. Watch official CRS Egypt announcements on their verified page.',
                'جهّز صورة الكارت الأصفر وشهادات الميلاد، وفيه مدارس مجتمعية ممتازة في المعادي وفيصل ومدينة نصر بتساعد الأطفال في المنهج.',
            ],
        },
        {
            category: 'dialect',
            title: () => `Just finished Lesson 15! Difference between "Ayez" and "Mohtag"?`,
            body: () => `In the Dialect track I noticed both "عايز" (ayez) and "محتاج" (mohtag). When do Egyptians naturally use one over the other in daily talk?`,
            replies: [
                '"Ayez" = I want (ordering food, buying something: "Ayez shai mazbout"). "Mohtag" = I need (help, documents, medicine: "Ana mohtag mosa’da").',
                'عاش جداً إنك وصلت للدرس 15! "عايز" للطلب العادي و"محتاج" للحاجة الضرورية. الاتنين سهلين ومستخدمين كل يوم.',
            ],
        },
        {
            category: 'general',
            title: (n) => `Budget grocery shopping & fresh markets in ${n}`,
            body: (n) => `Sharing a tip: buying vegetables at the morning street market in ${n} saved our family almost 35% compared to big supermarkets this week! Any other budget tips?`,
            replies: [
                'Yes! Buying spices, lentils, and rice from an Attar (عطار) and bread from the local bakery (forn baladi) cuts monthly expenses a lot.',
                'فكرة ممتازة! وكمان سوق الخضار الصبح بدري أسعاره أرخص بكتير والخضار طازة.',
            ],
        },
        {
            category: 'culture',
            title: () => `First time invited to an Egyptian home for lunch — etiquette tips?`,
            body: () => `Our Egyptian neighbors invited us for Friday lunch! Should we bring sweets (halawiyat), take off shoes at the door, and what polite phrase do we say after eating?`,
            replies: [
                'Bringing a small box of basbousa or konafa is always appreciated! After eating say "Teslam eedak / eedik" (May your hands be blessed) and "El-akl tohfah!"',
                'جيب معاك علبة حلويات شرقية بسيطة، وبعد الأكل قول "تسلم إيديكم، الأكل تحفة ودايماً عامر" — هيفرحوا جداً!',
            ],
        },
        {
            category: 'work',
            title: (n) => `Free vocational & language workshops near ${n}`,
            body: (n) => `Has anyone attended the computer skills or barista/tailoring training programs offered through StARS or local community centers near ${n}?`,
            replies: [
                'StARS and Terre des Hommes regularly run free skills and livelihood workshops — check their official notice boards at the start of each month.',
                'أيوه! حضرت دورة إكسل ومهارات كمبيوتر وكانت مجانية ومفيدة جداً في الشغل.',
            ],
        },
        {
            category: 'transport',
            title: () => `Tips for riding the Cairo Metro Line 3 for the first time`,
            body: () => `I love how clean and air-conditioned Line 3 is! Remember there are dedicated ladies-only cars in the middle of the train (look for the pink/red sign on the platform).`,
            replies: [
                'Super helpful tip! Keep your paper ticket until you exit the gate because you need to insert it to open the turnstile at the end.',
                'وكمان ممكن تطلع كارت محفظة المترو لو بتركب كل يوم، بيوفر وقت الطابور في المحطات الزحمة.',
            ],
        },
        {
            category: 'dialect',
            title: () => `Funny Egyptian expressions that confused me at first 😄`,
            body: () => `Today my neighbor said "Ala rasi" (on my head) and "Men einaya" (from my eyes) when I asked for a small favor! Egyptian Arabic is honestly so warm once you learn it.`,
            replies: [
                'Wait until you hear "Ya bahr el-ilm" and "Sabah el-qeshta"! Practicing 10 minutes a day on Saleem made me understand jokes in the microbus.',
                'اللهجة المصرية فعلاً دافية جداً! "على راسي" و"من عينيا" معناها حاضر بكل حب.',
            ],
        },
        {
            category: 'general',
            title: (n) => `Best quiet places to study Arabic & practice with friends in ${n}?`,
            body: (n) => `Looking for a calm café or library near ${n} with good Wi-Fi where a few of us can practice Saleem dialect lessons together on Saturdays.`,
            replies: [
                'There are great study-friendly workspaces around Maadi Street 9 and Dokki with affordable day passes and quiet tables.',
                'لو قريب من المعادي أو الدقي، فيه مساحات عمل هادية جداً وأسعارها مناسبة للطلبة.',
            ],
        },
        {
            category: 'health',
            title: () => `Mental health & community support groups in Cairo`,
            body: () => `Moving to a new country can feel overwhelming sometimes. Just wanted to remind everyone that MSF and StARS offer free, confidential psychosocial support in multiple languages.`,
            replies: [
                'Thank you for sharing this! Talking with someone who speaks your language makes a huge difference.',
                'شكراً جداً على التذكير الجميل ده، الدعم النفسي مهم جداً وربنا يقوي الجميع.',
            ],
        },
    ];

    function build100PreviewPosts() {
        const posts = [];
        const now = Date.now();
        for (let i = 0; i < 100; i += 1) {
            const tpl = POST_TEMPLATES[i % POST_TEMPLATES.length];
            const persona = PERSONAS[i % PERSONAS.length];
            const neighborhood = NEIGHBORHOODS[(i * 3 + Math.floor(i / POST_TEMPLATES.length)) % NEIGHBORHOODS.length];
            const hoursAgo = Math.floor(i * 1.7) + (i === 0 ? 0 : 1);
            const createdMs = now - hoursAgo * 3600 * 1000 - (i % 47) * 60 * 1000;
            const createdDate = new Date(createdMs);

            const replyAuthors = [
                PERSONAS[(i + 5) % PERSONAS.length],
                PERSONAS[(i + 11) % PERSONAS.length],
            ];
            const replies = tpl.replies.map((txt, rIdx) => {
                const rDate = new Date(createdMs + (rIdx + 1) * 18 * 60 * 1000);
                return {
                    id: `demo-reply-${i + 1}-${rIdx + 1}`,
                    author: `${replyAuthors[rIdx % replyAuthors.length].name} (${replyAuthors[rIdx % replyAuthors.length].country})`,
                    text: txt,
                    timestamp: rDate.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
                };
            });

            const suffixNote = i >= POST_TEMPLATES.length
                ? ` (#${i + 1})`
                : '';

            posts.push({
                id: `community-topic-${i + 1}`,
                author: `${persona.name}`,
                nationality: `${persona.flag} ${persona.country}`,
                title: `${tpl.title(neighborhood)}${suffixNote}`,
                desc: tpl.body(neighborhood),
                category: tpl.category,
                hasPhoto: false,
                replyCount: replies.length,
                timestamp: createdDate.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
                createdMs,
                replies,
            });
        }
        return posts;
    }

    const previewPosts = build100PreviewPosts();
    const previewCategories = ['general', 'dialect', 'housing', 'legal', 'health', 'transport', 'education', 'culture', 'work'];

    // Dynamic active learners cohort for the live board preview
    const previewLearners = [
        { id: 'l1', name: 'Amina Hassan', country: 'Sudan', flag: '🇸🇩', xp: 1480, streak: 19, online: true },
        { id: 'l2', name: 'Dawit Tesfaye', country: 'Eritrea', flag: '🇪🇷', xp: 1320, streak: 16, online: true },
        { id: 'l3', name: 'Mona Khaled', country: 'Syria', flag: '🇸🇾', xp: 1190, streak: 14, online: true },
        { id: 'l4', name: 'Fadumo Abdi', country: 'Somalia', flag: '🇸🇴', xp: 1055, streak: 12, online: false },
        { id: 'l5', name: 'Youssef Osman', country: 'Sudan', flag: '🇸🇩', xp: 940, streak: 11, online: true },
        { id: 'l6', name: 'Selamawit Bekele', country: 'Ethiopia', flag: '🇪🇹', xp: 830, streak: 9, online: true },
        { id: 'l7', name: 'Tariq Mansour', country: 'Syria', flag: '🇸🇾', xp: 745, streak: 8, online: false },
        { id: 'l8', name: 'Nadia Deng', country: 'South Sudan', flag: '🇸🇸', xp: 660, streak: 7, online: true },
        { id: 'l9', name: 'Lina Al-Haddad', country: 'Yemen', flag: '🇾🇪', xp: 575, streak: 6, online: true },
        { id: 'l10', name: 'Biniam Kidane', country: 'Eritrea', flag: '🇪🇷', xp: 490, streak: 5, online: false },
        { id: 'l11', name: 'Abdirahman Warsame', country: 'Somalia', flag: '🇸🇴', xp: 410, streak: 4, online: true },
        { id: 'l12', name: 'Hawa Mahamat', country: 'Chad', flag: '🇹🇩', xp: 325, streak: 3, online: true },
    ];

    const EVENT_FEED_TEMPLATES = [
        (p) => ({ icon: 'fa-graduation-cap', color: '#0f8f87', text: `${p.flag} ${p.name} completed Dialect Lesson ${10 + Math.floor(Math.random() * 45)} • +30 XP` }),
        (p) => ({ icon: 'fa-fire', color: '#e4ad45', text: `${p.flag} ${p.name} extended their daily learning streak 🔥` }),
        (p) => ({ icon: 'fa-comments', color: '#258b64', text: `${p.flag} ${p.name} shared a helpful tip in Community Hub` }),
        (p) => ({ icon: 'fa-robot', color: '#09645f', text: `${p.flag} ${p.name} practiced Cairo Café roleplay with Saleem AI` }),
        (p) => ({ icon: 'fa-landmark', color: '#bc7c23', text: `${p.flag} ${p.name} finished Culture Lesson ${1 + Math.floor(Math.random() * 35)} • +25 XP` }),
        () => ({ icon: 'fa-calendar-check', color: '#0f8f87', text: `Cairo Arabic Speaking Circle • Maadi • ${14 + Math.floor(Math.random() * 12)} learners active` }),
        () => ({ icon: 'fa-shield-halved', color: '#258b64', text: `Community Housing & Lease Q&A Workshop • ${18 + Math.floor(Math.random() * 10)} joined` }),
    ];

    let lastHighlightedId = null;
    let activeEvents = [];
    let liveListeners = [];

    function createEventItem() {
        const p = PERSONAS[Math.floor(Math.random() * PERSONAS.length)];
        const tpl = EVENT_FEED_TEMPLATES[Math.floor(Math.random() * EVENT_FEED_TEMPLATES.length)];
        const item = tpl(p);
        const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        return { ...item, time: nowStr, id: `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` };
    }

    for (let i = 0; i < 4; i += 1) {
        activeEvents.push(createEventItem());
    }

    function computeBadge(xp) {
        if (xp >= 1000) return 'Dialect Legend';
        if (xp >= 500) return 'Cairo Explorer';
        if (xp >= 200) return 'Street Wise';
        return 'Dialect Learner';
    }

    function escapeHtmlSafe(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function renderLiveEventsStrip(containerId, anchorSelector) {
        const anchor = document.querySelector(anchorSelector);
        if (!anchor) return;
        let strip = document.getElementById(containerId);
        if (!strip) {
            strip = document.createElement('div');
            strip.id = containerId;
            strip.className = 'saleem-live-events-strip';
            strip.style.cssText = 'margin:0 0 16px;padding:12px 14px;border-radius:14px;background:var(--color-primary-soft,#e2f3ef);border:1px solid #bfe2db;display:flex;flex-direction:column;gap:8px;';
            anchor.parentNode.insertBefore(strip, anchor);
        }

        const onlineCount = previewLearners.filter(l => l.online).length + 1 + Math.floor(Math.random() * 3);
        strip.innerHTML = `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                <span style="display:inline-flex;align-items:center;gap:7px;font-size:12.5px;font-weight:800;color:var(--color-secondary,#123342);">
                    <span style="width:9px;height:9px;border-radius:50%;background:var(--color-success,#258b64);display:inline-block;box-shadow:0 0 0 3px rgba(37,139,100,0.22);"></span>
                    Live Community Activity &amp; Events
                </span>
                <span style="font-size:11.5px;font-weight:700;color:var(--color-primary-dark,#09645f);background:#ffffff;padding:3px 10px;border-radius:999px;border:1px solid #bfe2db;">
                    <i class="fa-solid fa-users" aria-hidden="true"></i> ${onlineCount} active now · ${previewPosts.length} discussions
                </span>
            </div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:8px;">
                ${activeEvents.slice(0, 3).map(ev => `
                    <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:10px;background:#ffffff;border:1px solid var(--border-soft,#dce8e6);font-size:12px;color:var(--text-primary,#12313b);">
                        <i class="fa-solid ${ev.icon}" style="color:${ev.color};flex-shrink:0;" aria-hidden="true"></i>
                        <span style="flex:1;line-height:1.35;">${escapeHtmlSafe(ev.text)}</span>
                        <span style="font-size:10.5px;color:var(--text-muted,#71828a);white-space:nowrap;">${escapeHtmlSafe(ev.time)}</span>
                    </div>
                `).join('')}
            </div>
        `;
    }

    function renderLeaderboard(body, options = {}) {
        if (!body) return;
        const userXP = parseInt(localStorage.getItem('saleem_user_xp') || '0', 10) || 0;
        const userStreak = options.userStreak ?? (parseInt(localStorage.getItem('saleem_streak') || '1', 10) || 1);
        const userName = localStorage.getItem('saleem_user_name') || 'You';
        const userNat = localStorage.getItem('saleem_user_nationality') || 'Egypt';
        const daysLabel = options.daysLabel || 'days';
        const youLabel = options.youLabel || 'You';

        const combined = [
            ...previewLearners.map(l => ({ ...l, isMe: false })),
            { id: 'current-user', name: userName, country: userNat, flag: '⭐', xp: userXP, streak: userStreak, online: true, isMe: true },
        ].sort((a, b) => b.xp - a.xp || b.streak - a.streak);

        body.innerHTML = combined.map((entry, idx) => {
            const rank = idx + 1;
            const rankCls = rank <= 3 ? `rank-${rank}` : '';
            const badge = computeBadge(entry.xp);
            const isHighlighted = entry.id === lastHighlightedId;
            const rowBg = entry.isMe
                ? 'background:rgba(15,143,135,0.12);font-weight:700;'
                : (isHighlighted ? 'background:rgba(228,173,69,0.16);transition:background 0.6s ease;' : '');
            const onlineDot = entry.online
                ? '<span title="Active now" style="display:inline-block;width:7px;height:7px;border-radius:50%;background:var(--color-success,#258b64);margin-inline-end:6px;"></span>'
                : '<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#cbd5e1;margin-inline-end:6px;"></span>';

            return `
                <tr style="${rowBg}">
                    <td><span class="rank-badge ${rankCls}">${rank}</span></td>
                    <td>${onlineDot}<strong>${escapeHtmlSafe(entry.name)}</strong>${entry.isMe ? ` <span style="font-size:11px;color:var(--color-primary-dark,#09645f);">(${escapeHtmlSafe(youLabel)})</span>` : ''}</td>
                    <td>${escapeHtmlSafe(entry.flag ? `${entry.flag} ${entry.country}` : entry.country)}</td>
                    <td><strong style="color: var(--color-primary-dark, #09645f);">${entry.xp.toLocaleString()} XP</strong>${isHighlighted ? ' <span style="font-size:10.5px;color:var(--color-success,#258b64);font-weight:800;">▲</span>' : ''}</td>
                    <td>🔥 ${entry.streak} ${escapeHtmlSafe(daysLabel)}</td>
                    <td><span class="tag" style="border-color: var(--color-celebration, #e4ad45); color: var(--color-warning, #bc7c23);">${escapeHtmlSafe(badge)}</span></td>
                </tr>
            `;
        }).join('');

        renderLiveEventsStrip('learning-live-events-strip', '.leaderboard-table');
    }

    function queryPosts({ category = 'all', q = '', page = 1, limit = 15 } = {}) {
        const cleanCat = String(category || 'all').trim().toLowerCase();
        const needle = String(q || '').trim().toLowerCase();

        const filtered = previewPosts.filter(p => {
            if (cleanCat && cleanCat !== 'all' && p.category.toLowerCase() !== cleanCat) return false;
            if (needle) {
                const hay = `${p.title} ${p.desc} ${p.author} ${p.nationality} ${p.replies.map(r => r.text).join(' ')}`.toLowerCase();
                if (!hay.includes(needle)) return false;
            }
            return true;
        });

        const start = (Math.max(1, page) - 1) * limit;
        const slice = filtered.slice(start, start + limit);
        return {
            posts: slice,
            categories: previewCategories,
            hasMore: start + limit < filtered.length,
            total: filtered.length,
        };
    }

    function getPostById(id) {
        return previewPosts.find(p => p.id === id) || null;
    }

    function addPost({ title, desc, category }) {
        const userName = localStorage.getItem('saleem_user_name') || 'You';
        const userNat = localStorage.getItem('saleem_user_nationality') || 'Egypt';
        const newPost = {
            id: `community-topic-${Date.now()}`,
            author: userName,
            nationality: userNat,
            title,
            desc: desc || title,
            category: category || 'general',
            hasPhoto: false,
            replyCount: 0,
            timestamp: new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
            createdMs: Date.now(),
            replies: [],
        };
        previewPosts.unshift(newPost);
        activeEvents.unshift({
            icon: 'fa-comments',
            color: '#0f8f87',
            text: `${userName} posted a new question in ${newPost.category}`,
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            id: `ev-${Date.now()}`,
        });
        activeEvents = activeEvents.slice(0, 6);
        return newPost;
    }

    function addReply(postId, text) {
        const post = getPostById(postId);
        if (!post) return null;
        const userName = localStorage.getItem('saleem_user_name') || 'You';
        const reply = {
            id: `demo-reply-${Date.now()}`,
            author: userName,
            text,
            timestamp: new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
        };
        post.replies.push(reply);
        post.replyCount = post.replies.length;
        return reply;
    }

    function onLiveTick(fn) {
        if (typeof fn === 'function') liveListeners.push(fn);
    }

    // Organic live visual activity heartbeat (strictly in-memory for ?demo=1 preview)
    setInterval(() => {
        // Randomly boost 1 learner's XP and toggle an online presence so the board feels alive
        const idx = Math.floor(Math.random() * previewLearners.length);
        const learner = previewLearners[idx];
        const gain = [15, 20, 25, 30, 35][Math.floor(Math.random() * 5)];
        learner.xp += gain;
        learner.online = true;
        if (Math.random() < 0.25) learner.streak += 1;
        lastHighlightedId = learner.id;

        const toggleIdx = (idx + 3) % previewLearners.length;
        previewLearners[toggleIdx].online = Math.random() > 0.35;

        // Push a fresh rotating live event
        activeEvents.unshift(createEventItem());
        activeEvents = activeEvents.slice(0, 6);

        renderLiveEventsStrip('learning-live-events-strip', '.leaderboard-table');
        renderLiveEventsStrip('community-live-events-strip', '#community-posts-list');

        for (const fn of liveListeners) {
            try { fn(); } catch {}
        }
    }, 7500);

    window.__SALEEM_DEMO_PREVIEW__ = {
        active: true,
        postsCount: previewPosts.length,
        renderLeaderboard,
        renderLiveEventsStrip,
        queryPosts,
        getPostById,
        addPost,
        addReply,
        onLiveTick,
    };
})();

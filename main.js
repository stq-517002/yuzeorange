// =========================================
// 站点个性化配置（以后想换头像、简介、B站/直播间链接，直接改这里即可）
// =========================================
const SITE_CONFIG = {
    title: "鱼沢Orange",
    bio: "B站虚拟主播「鱼沢Orange」（妖精管理局·猫猫祟祟）的专属音声按钮站！点击任意按钮即可播放，支持搜索、收藏、鬼畜重叠与倍速玩梗 🍊",
    // 如果有头像图片链接（如 OSS / 图床链接），填在下面引号里就会自动替换默认橘子徽章
    avatarUrl: "https://i0.hdslb.com/bfs/face/54f9ac260a0daba5177550a296c5d083478e1075.jpg",
    // Cloudflare Worker 全站播放统计接口地址（部署好 Worker 后把网址填进下面引号里，末尾不要带斜杠）
    // 例如："https://yuzeorange-stats.你的子域名.workers.dev"
    statsApiUrl: "https://yuzeorange-stats.shaotianqi625.workers.dev",
    links: [
        {
            label: "B站主页",
            icon: "📺",
            url: "https://space.bilibili.com/3546980622010599",
            primary: true
        },
        {
            label: "B站直播间",
            icon: "🎙️",
            url: "https://live.bilibili.com/1768503105",
            primary: false
        },
        {
            label: "百度网盘打包下载",
            icon: "📦",
            url: "https://pan.baidu.com/s/18RwRZqQeJ8bSAuhXMldkzQ?pwd=dba3",
            primary: false
        }
    ]
};

// =========================================
// 全局状态
// =========================================
const STORAGE_KEYS = {
    THEME: "yuze_orange_theme",
    FAVORITES: "yuze_orange_favorites",
    VOLUME: "yuze_orange_volume",
    RATE: "yuze_orange_rate",
    OVERLAP: "yuze_orange_overlap",
    MODE: "yuze_orange_mode",
    LOCAL_PLAYS: "yuze_orange_local_plays",
    LOCAL_TOTAL_PLAYS: "yuze_orange_local_total_plays"
};

let normalizedAudios = []; // 带唯一 _uid 和 _statKey 的音频列表
let audioByUid = new Map();
let categoriesOrder = [];

let playMode = "single"; // single | loop | random | sequence
let overlapPlay = true;
let masterVolume = 0.8;
let lastVolumeBeforeMute = 0.8;
let playbackRate = 1.0;

let activeAudios = []; // { instanceId, uid, audio, data }
let playQueue = []; // [audioData, ...]
let autoNextTimer = null;
let playbackSessionId = 0; // 每次停止都会递增，防止旧回调继续触发连播

let favoritesSet = new Set();
let collapsedCategories = new Set();
let showOnlyFavorites = false;
let showOnlyNew = false;
let showRankMode = false;
let rankTab = "global"; // global | local
let searchKeyword = "";

// 播放次数统计状态（全站 + 个人）
let globalPlayCounts = {}; // { [statKey]: number }
let globalTotalPlays = 0;
let globalStatsLoaded = false;
let globalStatsError = false;
let localPlayCounts = {}; // { [statKey]: number }
let localTotalPlays = 0;
let pendingHitQueue = []; // 待批量上报给 Cloudflare Worker 的 statKey
let hitFlushTimer = null;

// =========================================
// 初始化
// =========================================
document.addEventListener("DOMContentLoaded", () => {
    prepareAudioData();
    loadUserPreferences();
    initProfileCard();
    initControlsAndEvents();
    renderAll();
    updateStatusDisplay();
    fetchGlobalPlayStats();
});

function prepareAudioData() {
    const rawList = (typeof audioData !== "undefined" && Array.isArray(audioData)) ? audioData : [];
    const seenCategories = new Set();
    const seenIdCount = new Map();

    normalizedAudios = rawList.map((item, index) => {
        const uid = `a_${index}_${item.id ?? index}`;
        const category = (item.category || "未分类").trim();
        if (!seenCategories.has(category)) {
            seenCategories.add(category);
            categoriesOrder.push(category);
        }
        const rawId = item.id !== undefined && item.id !== null ? String(item.id) : String(index);
        const dupSeq = (seenIdCount.get(rawId) || 0) + 1;
        seenIdCount.set(rawId, dupSeq);
        const statKey = dupSeq === 1 ? `id_${rawId}` : `id_${rawId}_${dupSeq}`;

        const entry = {
            ...item,
            category,
            _uid: uid,
            _statKey: statKey,
            _index: index,
            _favKey: item.url || `${category}::${item.name}`
        };
        audioByUid.set(uid, entry);
        return entry;
    });
}

function loadUserPreferences() {
    // 主题
    const savedTheme = localStorage.getItem(STORAGE_KEYS.THEME);
    if (savedTheme === "dark" || savedTheme === "light") {
        document.documentElement.setAttribute("data-theme", savedTheme);
    } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
        document.documentElement.setAttribute("data-theme", "dark");
    }

    // 收藏夹
    try {
        const savedFavs = JSON.parse(localStorage.getItem(STORAGE_KEYS.FAVORITES) || "[]");
        if (Array.isArray(savedFavs)) {
            favoritesSet = new Set(savedFavs);
        }
    } catch (_) {
        favoritesSet = new Set();
    }

    // 音量 / 倍速 / 重叠 / 模式
    const savedVol = parseFloat(localStorage.getItem(STORAGE_KEYS.VOLUME));
    if (!Number.isNaN(savedVol) && savedVol >= 0 && savedVol <= 1) {
        masterVolume = savedVol;
        lastVolumeBeforeMute = savedVol > 0 ? savedVol : 0.8;
    }

    const savedRate = parseFloat(localStorage.getItem(STORAGE_KEYS.RATE));
    if (!Number.isNaN(savedRate) && savedRate >= 0.5 && savedRate <= 3) {
        playbackRate = savedRate;
    }

    const savedOverlap = localStorage.getItem(STORAGE_KEYS.OVERLAP);
    if (savedOverlap !== null) {
        overlapPlay = savedOverlap === "true";
    }

    const savedMode = localStorage.getItem(STORAGE_KEYS.MODE);
    if (["single", "loop", "random", "sequence"].includes(savedMode)) {
        playMode = savedMode;
    }

    // 个人播放次数记录
    try {
        const savedLocalPlays = JSON.parse(localStorage.getItem(STORAGE_KEYS.LOCAL_PLAYS) || "{}");
        if (savedLocalPlays && typeof savedLocalPlays === "object" && !Array.isArray(savedLocalPlays)) {
            localPlayCounts = savedLocalPlays;
        }
    } catch (_) {
        localPlayCounts = {};
    }

    const savedLocalTotal = parseInt(localStorage.getItem(STORAGE_KEYS.LOCAL_TOTAL_PLAYS) || "", 10);
    if (!Number.isNaN(savedLocalTotal) && savedLocalTotal >= 0) {
        localTotalPlays = savedLocalTotal;
    } else {
        localTotalPlays = Object.values(localPlayCounts).reduce((sum, n) => sum + (Number(n) || 0), 0);
    }
}

function initProfileCard() {
    const titleEl = document.getElementById("siteTitle");
    const bioEl = document.getElementById("siteBio");
    const avatarWrap = document.getElementById("profileAvatar");
    const totalStats = document.getElementById("totalStats");
    const linksWrap = document.getElementById("profileLinks");

    if (titleEl) titleEl.textContent = SITE_CONFIG.title;
    if (bioEl) bioEl.textContent = SITE_CONFIG.bio;

    if (SITE_CONFIG.avatarUrl && avatarWrap) {
        avatarWrap.innerHTML = `<img src="${escapeHtml(SITE_CONFIG.avatarUrl)}" alt="${escapeHtml(SITE_CONFIG.title)} 头像" referrerpolicy="no-referrer">`;
    }

    if (totalStats) {
        totalStats.textContent = `🎵 共 ${normalizedAudios.length} 条音声 · ${categoriesOrder.length} 个分类`;
    }

    updateFavStats();
    updatePlayStatsHeader();

    if (linksWrap) {
        linksWrap.innerHTML = "";
        SITE_CONFIG.links.forEach(link => {
            if (link.url) {
                const a = document.createElement("a");
                a.className = `profile-link-btn${link.primary ? " primary" : ""}`;
                a.href = link.url;
                a.target = "_blank";
                a.rel = "noopener noreferrer";
                a.innerHTML = `<span>${link.icon}</span><span>${escapeHtml(link.label)}</span>`;
                linksWrap.appendChild(a);
            } else {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "profile-link-btn";
                btn.innerHTML = `<span>${link.icon}</span><span>${escapeHtml(link.label)}</span>`;
                btn.addEventListener("click", () => {
                    showToast(`${link.label}链接暂未设置，可在 main.js 顶部填入`);
                });
                linksWrap.appendChild(btn);
            }
        });
    }
}

function updateFavStats() {
    const favStats = document.getElementById("favStats");
    if (favStats) {
        favStats.textContent = `⭐ ${favoritesSet.size} 收藏`;
    }
}

// =========================================
// 事件绑定
// =========================================
function initControlsAndEvents() {
    // 主题切换
    document.getElementById("themeToggleBtn")?.addEventListener("click", () => {
        const isDark = document.documentElement.getAttribute("data-theme") === "dark";
        const nextTheme = isDark ? "light" : "dark";
        document.documentElement.setAttribute("data-theme", nextTheme);
        localStorage.setItem(STORAGE_KEYS.THEME, nextTheme);
        showToast(nextTheme === "dark" ? "已切换至深色模式 🌙" : "已切换至暖阳浅色模式 ☀️");
    });

    // 快捷键弹窗
    const modal = document.getElementById("shortcutsModal");
    document.getElementById("shortcutsBtn")?.addEventListener("click", () => {
        modal?.classList.remove("hidden");
    });
    document.getElementById("closeShortcutsBtn")?.addEventListener("click", () => {
        modal?.classList.add("hidden");
    });
    modal?.addEventListener("click", e => {
        if (e.target === modal) modal.classList.add("hidden");
    });

    // 搜索框
    const searchInput = document.getElementById("searchInput");
    const clearSearchBtn = document.getElementById("clearSearchBtn");
    searchInput?.addEventListener("input", e => {
        searchKeyword = e.target.value.trim();
        clearSearchBtn?.classList.toggle("hidden", !searchKeyword);
        renderAll();
    });
    clearSearchBtn?.addEventListener("click", () => {
        if (searchInput) searchInput.value = "";
        searchKeyword = "";
        clearSearchBtn.classList.add("hidden");
        renderAll();
        searchInput?.focus();
    });

    // 只看最新
    const newFilterBtn = document.getElementById("newFilterBtn");
    const favFilterBtn = document.getElementById("favFilterBtn");
    const hotFilterBtn = document.getElementById("hotFilterBtn");

    hotFilterBtn?.addEventListener("click", () => {
        showRankMode = !showRankMode;
        hotFilterBtn.classList.toggle("active", showRankMode);
        if (showRankMode && !hasStatsApi()) {
            rankTab = "local";
        }
        renderAll();
    });

    newFilterBtn?.addEventListener("click", () => {
        showOnlyNew = !showOnlyNew;
        newFilterBtn.classList.toggle("active", showOnlyNew);
        renderAll();
    });

    // 只看收藏
    favFilterBtn?.addEventListener("click", () => {
        showOnlyFavorites = !showOnlyFavorites;
        favFilterBtn.classList.toggle("active", showOnlyFavorites);
        renderAll();
    });

    // 页面关闭/切后台前把未发送的点击统计兜底发出
    window.addEventListener("pagehide", () => flushPendingHits(true));
    document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
            flushPendingHits(true);
        }
    });

    // 全部折叠 / 展开
    document.getElementById("toggleAllCollapseBtn")?.addEventListener("click", () => {
        const allSections = document.querySelectorAll(".category-section");
        const allCollapsed = collapsedCategories.size >= categoriesOrder.length;
        if (allCollapsed) {
            collapsedCategories.clear();
            allSections.forEach(sec => sec.classList.remove("collapsed"));
        } else {
            categoriesOrder.forEach(cat => collapsedCategories.add(cat));
            allSections.forEach(sec => {
                if (!sec.classList.contains("fav-section")) {
                    sec.classList.add("collapsed");
                }
            });
        }
        updateCollapseAllButtonUI();
    });

    // 重置筛选
    document.getElementById("resetFilterBtn")?.addEventListener("click", () => {
        searchKeyword = "";
        showOnlyFavorites = false;
        showOnlyNew = false;
        showRankMode = false;
        if (searchInput) searchInput.value = "";
        clearSearchBtn?.classList.add("hidden");
        favFilterBtn?.classList.remove("active");
        newFilterBtn?.classList.remove("active");
        hotFilterBtn?.classList.remove("active");
        renderAll();
    });

    // 底部控制条
    document.getElementById("randomPlayBtn")?.addEventListener("click", () => playRandomAudio());
    document.getElementById("stopAllBtn")?.addEventListener("click", () => stopAllAudio());

    // 自定义模式下拉菜单
    initCustomDropdown({
        dropdownId: "playModeDropdown",
        triggerId: "playModeTrigger",
        menuId: "playModeMenu",
        labelId: "playModeLabel",
        iconId: "playModeIcon",
        initialValue: playMode,
        onSelect: val => changePlayMode(val)
    });

    // 自定义倍速下拉菜单
    initCustomDropdown({
        dropdownId: "rateDropdown",
        triggerId: "rateTrigger",
        menuId: "rateMenu",
        labelId: "rateLabel",
        initialValue: String(playbackRate),
        onSelect: val => changePlaybackRate(parseFloat(val))
    });

    // 点击空白处关闭自定义下拉菜单
    document.addEventListener("click", e => {
        if (!e.target.closest(".custom-dropdown")) {
            closeAllDropdowns();
        }
    });

    const overlapToggle = document.getElementById("overlapToggle");
    if (overlapToggle) {
        overlapToggle.checked = overlapPlay;
        overlapToggle.addEventListener("change", e => toggleOverlap(e.target.checked));
    }

    const volumeSlider = document.getElementById("volumeSlider");
    const volumeValue = document.getElementById("volumeValue");
    const muteBtn = document.getElementById("muteBtn");
    if (volumeSlider) {
        volumeSlider.value = String(Math.round(masterVolume * 100));
        if (volumeValue) volumeValue.textContent = `${Math.round(masterVolume * 100)}%`;
        updateVolumeIcon();
        volumeSlider.addEventListener("input", e => {
            const val = parseInt(e.target.value, 10) / 100;
            setMasterVolume(val);
        });
    }
    muteBtn?.addEventListener("click", () => {
        if (masterVolume > 0) {
            lastVolumeBeforeMute = masterVolume;
            setMasterVolume(0);
        } else {
            setMasterVolume(lastVolumeBeforeMute || 0.8);
        }
    });

    // 回到顶部
    const backToTopBtn = document.getElementById("backToTopBtn");
    window.addEventListener("scroll", () => {
        if (!backToTopBtn) return;
        backToTopBtn.classList.toggle("hidden", window.scrollY < 320);
    }, { passive: true });
    backToTopBtn?.addEventListener("click", () => {
        window.scrollTo({ top: 0, behavior: "smooth" });
    });

    // 键盘快捷键
    document.addEventListener("keydown", e => {
        const tag = (e.target.tagName || "").toLowerCase();
        const isTyping = tag === "input" || tag === "textarea" || tag === "select";

        if (e.key === "Escape") {
            if (document.querySelector(".custom-dropdown.open")) {
                closeAllDropdowns();
                return;
            }
            if (!modal?.classList.contains("hidden")) {
                modal?.classList.add("hidden");
                return;
            }
            if (isTyping) {
                e.target.blur();
                return;
            }
            stopAllAudio();
            return;
        }

        if (isTyping) return;

        if (e.key === "/") {
            e.preventDefault();
            searchInput?.focus();
            searchInput?.select();
        } else if (e.key === " ") {
            e.preventDefault();
            togglePauseResume();
        } else if (e.key === "r" || e.key === "R") {
            playRandomAudio();
        } else if (e.key === "s" || e.key === "S") {
            stopAllAudio();
        } else if (e.key === "o" || e.key === "O") {
            const toggle = document.getElementById("overlapToggle");
            if (toggle) {
                toggle.checked = !toggle.checked;
                toggleOverlap(toggle.checked);
            }
        }
    });
}

function closeAllDropdowns(exceptId = null) {
    document.querySelectorAll(".custom-dropdown").forEach(dd => {
        if (exceptId && dd.id === exceptId) return;
        dd.classList.remove("open");
        dd.querySelector(".dropdown-menu")?.classList.add("hidden");
        dd.querySelector(".dropdown-trigger")?.setAttribute("aria-expanded", "false");
    });
}

function initCustomDropdown({ dropdownId, triggerId, menuId, labelId, iconId, initialValue, onSelect }) {
    const dropdown = document.getElementById(dropdownId);
    const trigger = document.getElementById(triggerId);
    const menu = document.getElementById(menuId);
    const labelEl = document.getElementById(labelId);
    const iconEl = iconId ? document.getElementById(iconId) : null;
    if (!dropdown || !trigger || !menu) return;

    const items = [...menu.querySelectorAll(".dropdown-item")];

    function syncUI(val) {
        const matched = items.find(btn => btn.dataset.value === String(val)) || items[0];
        items.forEach(btn => btn.classList.toggle("active", btn === matched));
        if (matched) {
            if (labelEl && matched.dataset.label) labelEl.textContent = matched.dataset.label;
            if (iconEl && matched.dataset.icon) iconEl.textContent = matched.dataset.icon;
        }
    }

    syncUI(initialValue);

    trigger.addEventListener("click", e => {
        e.stopPropagation();
        const willOpen = !dropdown.classList.contains("open");
        closeAllDropdowns(willOpen ? dropdownId : null);
        dropdown.classList.toggle("open", willOpen);
        menu.classList.toggle("hidden", !willOpen);
        trigger.setAttribute("aria-expanded", String(willOpen));
    });

    items.forEach(item => {
        item.addEventListener("click", e => {
            e.stopPropagation();
            const val = item.dataset.value;
            syncUI(val);
            closeAllDropdowns();
            if (onSelect) onSelect(val);
        });
    });
}

// =========================================
// 渲染逻辑（搜索、收藏、分类导航）
// =========================================
function getFilteredAudios() {
    const kw = searchKeyword.toLowerCase();
    return normalizedAudios.filter(audio => {
        if (showOnlyNew && !audio.isNew) {
            return false;
        }
        if (showOnlyFavorites && !favoritesSet.has(audio._favKey)) {
            return false;
        }
        if (kw) {
            const nameMatch = (audio.name || "").toLowerCase().includes(kw);
            const catMatch = (audio.category || "").toLowerCase().includes(kw);
            return nameMatch || catMatch;
        }
        return true;
    });
}

function renderAll() {
    const container = document.getElementById("audioButtons");
    const nav = document.getElementById("categoryNav");
    const emptyState = document.getElementById("emptyState");
    const resultBar = document.getElementById("searchResultBar");

    if (!container || !nav) return;

    const filtered = getFilteredAudios();
    container.innerHTML = "";
    nav.innerHTML = "";

    // 搜索结果统计条
    if (searchKeyword || showOnlyFavorites || showOnlyNew || showRankMode) {
        resultBar.classList.remove("hidden");
        const descParts = [];
        if (showRankMode) descParts.push(rankTab === "global" ? "🔥 全站热门排行" : "🎧 我的常听排行");
        if (showOnlyNew) descParts.push("仅看最新");
        if (showOnlyFavorites) descParts.push("仅看收藏");
        if (searchKeyword) descParts.push(`关键词「${escapeHtml(searchKeyword)}」`);
        resultBar.innerHTML = `<span>${descParts.join(" · ")}：共 <strong>${filtered.length}</strong> 条音声</span>`;
    } else {
        resultBar.classList.add("hidden");
    }

    if (filtered.length === 0) {
        emptyState?.classList.remove("hidden");
        const emptyTitle = document.getElementById("emptyTitle");
        const emptyDesc = document.getElementById("emptyDesc");
        if (showOnlyFavorites && !searchKeyword) {
            if (emptyTitle) emptyTitle.textContent = "收藏夹还是空的";
            if (emptyDesc) emptyDesc.textContent = "点击任意音声按钮右侧的小星星 ☆，就能把它加入收藏夹啦";
        } else {
            if (emptyTitle) emptyTitle.textContent = "没有找到匹配的音声";
            if (emptyDesc) emptyDesc.textContent = "试试换个关键词，或者重置筛选条件看看吧";
        }
        return;
    }

    emptyState?.classList.add("hidden");

    // 排行榜专属视图
    if (showRankMode) {
        container.appendChild(createFullRankingSection(filtered));
        updateButtonStates();
        updateCollapseAllButtonUI();
        return;
    }

    // 收藏置顶区（非筛选状态下，有收藏时置顶展示）
    const favAudios = normalizedAudios.filter(a => favoritesSet.has(a._favKey));
    if (!showOnlyFavorites && !showOnlyNew && !searchKeyword && favAudios.length > 0) {
        nav.appendChild(createNavPill("⭐ 我的收藏", favAudios.length, "cat-sec-favorites"));
        container.appendChild(createCategorySection("⭐ 我的收藏", favAudios, "cat-sec-favorites", true));
    }

    // 首页热门 TOP 10 置顶区（非筛选状态下，有播放记录时展示）
    if (!showOnlyFavorites && !showOnlyNew && !searchKeyword) {
        const topList = getRankedAudios(normalizedAudios, hasStatsApi() && globalStatsLoaded ? "global" : "local", 10, true);
        if (topList.length > 0) {
            const topTitle = hasStatsApi() && globalStatsLoaded ? "🔥 全站热门 TOP 10" : "🔥 我的常听 TOP 10";
            nav.appendChild(createNavPill("🔥 热门榜", topList.length, "cat-sec-hot-top"));
            container.appendChild(createHotTopSection(topTitle, topList, "cat-sec-hot-top"));
        }
    }

    // 按分类分组渲染
    const grouped = new Map();
    categoriesOrder.forEach(cat => grouped.set(cat, []));
    filtered.forEach(audio => {
        if (!grouped.has(audio.category)) grouped.set(audio.category, []);
        grouped.get(audio.category).push(audio);
    });

    let catIdx = 0;
    grouped.forEach((audios, category) => {
        if (audios.length === 0) return;
        const secId = `cat-sec-${catIdx++}`;
        nav.appendChild(createNavPill(category, audios.length, secId));
        container.appendChild(createCategorySection(category, audios, secId, false));
    });

    updateButtonStates();
    updateCollapseAllButtonUI();
}

function createNavPill(label, count, targetId) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cat-nav-pill";
    btn.innerHTML = `<span>${escapeHtml(label)}</span><span class="pill-count">${count}</span>`;
    btn.addEventListener("click", () => {
        const target = document.getElementById(targetId);
        if (target) {
            target.classList.remove("collapsed");
            collapsedCategories.delete(label);
            updateCollapseAllButtonUI();
            target.scrollIntoView({ behavior: "smooth", block: "start" });
        }
    });
    return btn;
}

function createCategorySection(category, audios, sectionId, isFavSection) {
    const section = document.createElement("section");
    section.id = sectionId;
    section.className = `category-section${isFavSection ? " fav-section" : ""}`;
    if (!isFavSection && !searchKeyword && collapsedCategories.has(category)) {
        section.classList.add("collapsed");
    }

    const header = document.createElement("div");
    header.className = "category-header";
    header.innerHTML = `
        <div class="category-header-left">
            <h2 class="category-title">${escapeHtml(category)}</h2>
            <span class="category-count">${audios.length}</span>
        </div>
        <div class="category-header-right">
            <button type="button" class="cat-random-btn" title="在本分类中随机播放一条">🎲 随机</button>
            <button type="button" class="collapse-chevron" title="折叠/展开本分类" aria-label="折叠或展开本分类">▾</button>
        </div>
    `;

    // 单分类随机播放
    header.querySelector(".cat-random-btn").addEventListener("click", e => {
        e.stopPropagation();
        const pick = audios[Math.floor(Math.random() * audios.length)];
        if (pick) handleAudioClick(pick);
    });

    // 折叠/展开
    header.addEventListener("click", () => {
        const nowCollapsed = section.classList.toggle("collapsed");
        if (!isFavSection) {
            if (nowCollapsed) collapsedCategories.add(category);
            else collapsedCategories.delete(category);
            updateCollapseAllButtonUI();
        }
    });

    const buttonsWrap = document.createElement("div");
    buttonsWrap.className = "category-buttons";

    audios.forEach(audio => {
        buttonsWrap.appendChild(createVoiceButtonElement(audio));
    });

    section.appendChild(header);
    section.appendChild(buttonsWrap);
    return section;
}

function updateCollapseAllButtonUI() {
    const icon = document.getElementById("toggleAllCollapseIcon");
    const text = document.getElementById("toggleAllCollapseText");
    const allCollapsed = categoriesOrder.length > 0 && collapsedCategories.size >= categoriesOrder.length;
    if (icon) icon.textContent = allCollapsed ? "⊞" : "⊟";
    if (text) text.textContent = allCollapsed ? "全部展开" : "全部折叠";
}

function toggleFavorite(audio) {
    if (favoritesSet.has(audio._favKey)) {
        favoritesSet.delete(audio._favKey);
        showToast(`已取消收藏「${audio.name}」`);
    } else {
        favoritesSet.add(audio._favKey);
        showToast(`已收藏「${audio.name}」⭐`);
    }
    localStorage.setItem(STORAGE_KEYS.FAVORITES, JSON.stringify([...favoritesSet]));
    updateFavStats();
    updatePlayStatsHeader();
    renderAll();
}

// =========================================
// 核心音频播放引擎（支持重叠 / 队列 / 循环 / 随机连播 / 顺序连播 / 倍速）
// =========================================
function sanitizeAudioUrl(rawUrl) {
    if (!rawUrl) return "";
    const trimmed = String(rawUrl).trim();
    // OSS 链接通常已完成百分号编码，仅在包含空格或非 ASCII 字符时再编码，避免破坏特殊字符
    if (/[^\x20-\x7E]|\s/.test(trimmed)) {
        try {
            return encodeURI(decodeURI(trimmed));
        } catch (_) {
            return encodeURI(trimmed);
        }
    }
    return trimmed;
}

function handleAudioClick(audioData) {
    clearAutoNextTimer();

    if (overlapPlay) {
        playAudioInstance(audioData, playbackSessionId);
    } else {
        if (activeAudios.length === 0 && playQueue.length === 0) {
            playAudioInstance(audioData, playbackSessionId);
        } else {
            playQueue.push(audioData);
            updateButtonStates();
            updateStatusDisplay();
            showToast(`已加入队列：${audioData.name}`);
        }
    }
}

function playAudioInstance(audioData, sessionId) {
    const url = sanitizeAudioUrl(audioData.url);
    const audio = new Audio();
    audio.preload = "auto";
    audio.volume = masterVolume;
    audio.playbackRate = playbackRate;
    audio.src = url;

    const instanceId = `inst_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const record = { instanceId, uid: audioData._uid, audio, data: audioData };

    activeAudios.push(record);
    recordAudioPlay(audioData);
    updateButtonStates();
    updateStatusDisplay(`正在播放：${audioData.name}`);

    audio.addEventListener("ended", () => {
        removeActiveAudio(instanceId);
        if (sessionId !== playbackSessionId) return;
        handleTrackEnded(audioData, sessionId);
    });

    audio.addEventListener("error", () => {
        removeActiveAudio(instanceId);
        if (sessionId !== playbackSessionId) return;
        updateStatusDisplay(`加载失败：${audioData.name}`);
        showToast(`音频加载失败：${audioData.name}`);
        if (!overlapPlay && playQueue.length > 0) {
            playNextFromQueue(sessionId);
        }
    });

    const playPromise = audio.play();
    if (playPromise !== undefined) {
        playPromise.catch(err => {
            removeActiveAudio(instanceId);
            if (err.name === "NotAllowedError") {
                showToast("浏览器限制了自动播放，请再次点击按钮即可 🔊");
                updateStatusDisplay("请点击任意音声按钮开始播放");
            } else {
                updateStatusDisplay(`播放失败：${audioData.name}`);
            }
        });
    }
}

function handleTrackEnded(finishedAudio, sessionId) {
    // 1. 优先消化非重叠模式下的队列
    if (!overlapPlay && playQueue.length > 0) {
        autoNextTimer = setTimeout(() => {
            if (sessionId !== playbackSessionId) return;
            playNextFromQueue(sessionId);
        }, 250);
        return;
    }

    // 2. 根据播放模式决定下一首（重叠和非重叠模式下均可生效）
    if (playMode === "loop") {
        autoNextTimer = setTimeout(() => {
            if (sessionId !== playbackSessionId) return;
            playAudioInstance(finishedAudio, sessionId);
        }, 300);
    } else if (playMode === "random") {
        autoNextTimer = setTimeout(() => {
            if (sessionId !== playbackSessionId) return;
            const pool = getFilteredAudios();
            const sourceList = pool.length > 0 ? pool : normalizedAudios;
            if (sourceList.length === 0) return;
            let next = sourceList[Math.floor(Math.random() * sourceList.length)];
            if (sourceList.length > 1 && next._uid === finishedAudio._uid) {
                next = sourceList[(sourceList.indexOf(next) + 1) % sourceList.length];
            }
            playAudioInstance(next, sessionId);
        }, 450);
    } else if (playMode === "sequence") {
        autoNextTimer = setTimeout(() => {
            if (sessionId !== playbackSessionId) return;
            const nextIdx = (finishedAudio._index + 1) % normalizedAudios.length;
            const next = normalizedAudios[nextIdx];
            if (next) playAudioInstance(next, sessionId);
        }, 350);
    } else {
        if (activeAudios.length === 0) {
            updateStatusDisplay("播放完成 · 等待下一次点击");
        }
    }
}

function playNextFromQueue(sessionId) {
    if (playQueue.length === 0) {
        if (activeAudios.length === 0) {
            updateStatusDisplay("播放完成");
        }
        return;
    }
    const nextAudio = playQueue.shift();
    updateButtonStates();
    playAudioInstance(nextAudio, sessionId);
}

function removeActiveAudio(instanceId) {
    const idx = activeAudios.findIndex(item => item.instanceId === instanceId);
    if (idx > -1) {
        activeAudios.splice(idx, 1);
    }
    updateButtonStates();
    updateStatusDisplay();
}

function clearAutoNextTimer() {
    if (autoNextTimer) {
        clearTimeout(autoNextTimer);
        autoNextTimer = null;
    }
}

function playRandomAudio() {
    const pool = getFilteredAudios();
    const list = pool.length > 0 ? pool : normalizedAudios;
    if (list.length === 0) {
        showToast("当前没有可播放的音频");
        return;
    }
    const pick = list[Math.floor(Math.random() * list.length)];
    handleAudioClick(pick);
}

function stopAllAudio() {
    playbackSessionId += 1;
    clearAutoNextTimer();

    activeAudios.forEach(item => {
        try {
            item.audio.pause();
            item.audio.currentTime = 0;
        } catch (_) {}
    });
    activeAudios = [];
    playQueue = [];

    updateButtonStates();
    updateStatusDisplay("已停止所有播放");
}

function togglePauseResume() {
    if (activeAudios.length === 0) return;
    const anyPlaying = activeAudios.some(item => !item.audio.paused);
    if (anyPlaying) {
        activeAudios.forEach(item => item.audio.pause());
        updateStatusDisplay("已暂停（按空格继续）");
    } else {
        activeAudios.forEach(item => item.audio.play().catch(() => {}));
        const latest = activeAudios[activeAudios.length - 1];
        updateStatusDisplay(`正在播放：${latest.data.name}`);
    }
    updateEqAnimation();
}

function changePlayMode(mode) {
    playMode = mode;
    localStorage.setItem(STORAGE_KEYS.MODE, mode);
    const labels = {
        single: "普通模式",
        loop: "单曲循环模式 🔁",
        random: "随机连播模式 🔀",
        sequence: "顺序连播模式 ⏭️"
    };
    showToast(`已切换：${labels[mode] || mode}`);
}

function changePlaybackRate(rate) {
    playbackRate = rate;
    localStorage.setItem(STORAGE_KEYS.RATE, String(rate));
    activeAudios.forEach(item => {
        item.audio.playbackRate = rate;
    });
    showToast(`播放倍速：${rate}x`);
}

function toggleOverlap(isEnabled) {
    overlapPlay = isEnabled;
    localStorage.setItem(STORAGE_KEYS.OVERLAP, String(isEnabled));
    if (isEnabled) {
        playQueue = [];
        showToast("重叠播放已开启：可同时叠播多条音声 ⚡");
    } else {
        if (activeAudios.length > 1) {
            const keep = activeAudios[activeAudios.length - 1];
            activeAudios.slice(0, -1).forEach(item => {
                item.audio.pause();
                item.audio.currentTime = 0;
            });
            activeAudios = [keep];
        }
        showToast("重叠播放已关闭：将按队列顺序播放");
    }
    updateButtonStates();
    updateStatusDisplay();
}

function setMasterVolume(val) {
    masterVolume = Math.max(0, Math.min(1, val));
    localStorage.setItem(STORAGE_KEYS.VOLUME, String(masterVolume));
    activeAudios.forEach(item => {
        item.audio.volume = masterVolume;
    });

    const slider = document.getElementById("volumeSlider");
    const label = document.getElementById("volumeValue");
    const pct = Math.round(masterVolume * 100);
    if (slider) slider.value = String(pct);
    if (label) label.textContent = `${pct}%`;
    updateVolumeIcon();
}

function updateVolumeIcon() {
    const muteBtn = document.getElementById("muteBtn");
    if (!muteBtn) return;
    if (masterVolume === 0) muteBtn.textContent = "🔇";
    else if (masterVolume < 0.45) muteBtn.textContent = "🔉";
    else muteBtn.textContent = "🔊";
}

// =========================================
// 状态栏与按钮高亮同步
// =========================================
function updateButtonStates() {
    const playingUids = new Set(activeAudios.map(item => item.uid));
    const queuedUids = new Set(playQueue.map(item => item._uid));

    document.querySelectorAll(".category-btn").forEach(btn => {
        const uid = btn.dataset.uid;
        btn.classList.toggle("playing", playingUids.has(uid));
        btn.classList.toggle("queued", queuedUids.has(uid));
    });
}

function updateStatusDisplay(customText) {
    const nowPlaying = document.getElementById("nowPlaying");
    const activeBadge = document.getElementById("activeCountBadge");
    const queueBadge = document.getElementById("playQueue");

    if (nowPlaying && customText) {
        nowPlaying.textContent = customText;
    } else if (nowPlaying && activeAudios.length > 0) {
        const latest = activeAudios[activeAudios.length - 1];
        nowPlaying.textContent = `正在播放：${latest.data.name}`;
    }

    if (activeBadge) {
        activeBadge.textContent = `播放中: ${activeAudios.length}`;
    }

    if (queueBadge) {
        queueBadge.textContent = `队列: ${playQueue.length}`;
        queueBadge.classList.toggle("hidden", playQueue.length === 0);
    }

    updateEqAnimation();
}

function updateEqAnimation() {
    const eq = document.getElementById("eqBars");
    if (!eq) return;
    const isActivelyPlaying = activeAudios.some(item => !item.audio.paused);
    eq.classList.toggle("active", isActivelyPlaying);
}

// =========================================
// 工具函数
// =========================================
function escapeHtml(str) {
    return String(str || "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function highlightText(text, keyword) {
    const safe = escapeHtml(text);
    if (!keyword) return safe;
    const escapedKw = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(`(${escapedKw})`, "gi");
    return safe.replace(regex, '<mark class="hl">$1</mark>');
}

let toastTimer = null;
function showToast(message) {
    const container = document.getElementById("toastContainer");
    if (!container) return;
    container.innerHTML = "";
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = message;
    container.appendChild(el);

    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
        el.remove();
    }, 2000);
}

// =========================================
// 播放次数统计（Cloudflare Worker 全站 + 本地个人）与排行榜
// =========================================
function getStatsApiBase() {
    return (SITE_CONFIG.statsApiUrl || "").trim().replace(/\/+$/, "");
}

function hasStatsApi() {
    return /^https?:\/\//i.test(getStatsApiBase());
}

function formatCount(num) {
    const n = Number(num) || 0;
    if (n >= 100000) return `${(n / 10000).toFixed(1)}万`;
    return n.toLocaleString("zh-CN");
}

function getDisplayCount(audio, mode = null) {
    const useMode = mode || (hasStatsApi() && globalStatsLoaded ? "global" : "local");
    if (useMode === "global") {
        return Number(globalPlayCounts[audio._statKey]) || 0;
    }
    return Number(localPlayCounts[audio._statKey]) || 0;
}

function getPlayCountTooltip(audio) {
    const localN = Number(localPlayCounts[audio._statKey]) || 0;
    if (hasStatsApi() && globalStatsLoaded) {
        const globalN = Number(globalPlayCounts[audio._statKey]) || 0;
        return `全站播放 ${globalN} 次 · 我听过 ${localN} 次`;
    }
    return `我听过 ${localN} 次`;
}

function createVoiceButtonElement(audio, rankIndex = null, countMode = null) {
    const wrap = document.createElement("div");
    wrap.className = "voice-btn-wrap";

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "category-btn";
    btn.dataset.uid = audio._uid;
    btn.dataset.statKey = audio._statKey;
    btn.title = getPlayCountTooltip(audio);

    const countVal = getDisplayCount(audio, countMode);
    let rankBadgeHtml = "";
    if (rankIndex !== null) {
        const medals = ["🥇", "🥈", "🥉"];
        const medal = rankIndex < 3 ? medals[rankIndex] : `#${rankIndex + 1}`;
        const medalClass = rankIndex < 3 ? `rank-medal top-${rankIndex + 1}` : "rank-medal";
        rankBadgeHtml = `<span class="${medalClass}">${medal}</span>`;
    }

    const countBadgeHtml = countVal > 0
        ? `<span class="btn-play-count" data-count-mode="${countMode || "auto"}">${formatCount(countVal)}</span>`
        : `<span class="btn-play-count hidden" data-count-mode="${countMode || "auto"}">0</span>`;

    btn.innerHTML = `
        ${rankBadgeHtml}
        <span class="btn-play-dot" aria-hidden="true"></span>
        <span class="btn-wave" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="btn-name">${highlightText(audio.name, searchKeyword)}</span>
        ${audio.isNew ? '<span class="new-tag">NEW</span>' : ""}
        ${countBadgeHtml}
    `;
    btn.addEventListener("click", () => handleAudioClick(audio));

    const isFav = favoritesSet.has(audio._favKey);
    const starBtn = document.createElement("button");
    starBtn.type = "button";
    starBtn.className = `fav-star-btn${isFav ? " is-fav" : ""}`;
    starBtn.title = isFav ? "取消收藏" : "加入收藏";
    starBtn.setAttribute("aria-label", isFav ? "取消收藏" : "加入收藏");
    starBtn.textContent = isFav ? "★" : "☆";
    starBtn.addEventListener("click", e => {
        e.stopPropagation();
        toggleFavorite(audio);
    });

    wrap.appendChild(btn);
    wrap.appendChild(starBtn);
    return wrap;
}

function getRankedAudios(sourceList, mode = "global", limit = null, onlyNonZero = false) {
    const countsMap = mode === "global" ? globalPlayCounts : localPlayCounts;
    let list = sourceList.map(a => ({
        audio: a,
        count: Number(countsMap[a._statKey]) || 0
    }));
    if (onlyNonZero) {
        list = list.filter(item => item.count > 0);
    }
    list.sort((a, b) => b.count - a.count || a.audio._index - b.audio._index);
    if (limit !== null) {
        list = list.slice(0, limit);
    }
    return list.map(item => item.audio);
}

function createHotTopSection(title, topAudios, sectionId) {
    const section = document.createElement("section");
    section.id = sectionId;
    section.className = "category-section hot-section";

    const mode = hasStatsApi() && globalStatsLoaded ? "global" : "local";

    const header = document.createElement("div");
    header.className = "category-header";
    header.innerHTML = `
        <div class="category-header-left">
            <h2 class="category-title">${escapeHtml(title)}</h2>
            <span class="category-count">TOP ${topAudios.length}</span>
        </div>
        <div class="category-header-right">
            <button type="button" class="cat-random-btn view-full-rank-btn" title="查看完整排行榜">🏆 完整榜单</button>
            <button type="button" class="collapse-chevron" title="折叠/展开" aria-label="折叠或展开">▾</button>
        </div>
    `;

    header.querySelector(".view-full-rank-btn").addEventListener("click", e => {
        e.stopPropagation();
        showRankMode = true;
        rankTab = mode;
        document.getElementById("hotFilterBtn")?.classList.add("active");
        renderAll();
        window.scrollTo({ top: 0, behavior: "smooth" });
    });

    header.addEventListener("click", () => {
        section.classList.toggle("collapsed");
    });

    const buttonsWrap = document.createElement("div");
    buttonsWrap.className = "category-buttons";
    topAudios.forEach((audio, idx) => {
        buttonsWrap.appendChild(createVoiceButtonElement(audio, idx, mode));
    });

    section.appendChild(header);
    section.appendChild(buttonsWrap);
    return section;
}

function createFullRankingSection(filteredAudios) {
    const section = document.createElement("section");
    section.className = "category-section hot-section full-rank-section";

    const apiReady = hasStatsApi();
    if (!apiReady && rankTab === "global") {
        rankTab = "local";
    }

    const activeMode = rankTab;
    const ranked = getRankedAudios(filteredAudios, activeMode, null, false);
    const hasAnyCount = ranked.some(a => getDisplayCount(a, activeMode) > 0);

    const header = document.createElement("div");
    header.className = "category-header rank-header";
    header.innerHTML = `
        <div class="category-header-left">
            <h2 class="category-title">🏆 音声播放排行榜</h2>
            <div class="rank-tabs" role="tablist">
                <button type="button" class="rank-tab-btn${activeMode === "global" ? " active" : ""}" data-tab="global" ${!apiReady ? 'title="部署 Cloudflare Worker 后启用全站排行"' : ""}>
                    🔥 全站热门${!apiReady ? "（未配置）" : ""}
                </button>
                <button type="button" class="rank-tab-btn${activeMode === "local" ? " active" : ""}" data-tab="local">
                    🎧 我的常听
                </button>
            </div>
        </div>
        <div class="category-header-right">
            <button type="button" class="cat-random-btn exit-rank-btn">↩ 返回分类视图</button>
        </div>
    `;

    header.querySelectorAll(".rank-tab-btn").forEach(btn => {
        btn.addEventListener("click", e => {
            e.stopPropagation();
            const targetTab = btn.dataset.tab;
            if (targetTab === "global" && !hasStatsApi()) {
                showToast("全站排行需先在 main.js 顶部填入 Cloudflare Worker 地址哦");
                return;
            }
            rankTab = targetTab;
            renderAll();
        });
    });

    header.querySelector(".exit-rank-btn").addEventListener("click", e => {
        e.stopPropagation();
        showRankMode = false;
        document.getElementById("hotFilterBtn")?.classList.remove("active");
        renderAll();
    });

    const buttonsWrap = document.createElement("div");
    buttonsWrap.className = "category-buttons";

    if (!hasAnyCount) {
        const hint = document.createElement("p");
        hint.className = "rank-empty-hint";
        hint.textContent = activeMode === "global"
            ? (globalStatsError ? "全站数据加载失败，请稍后刷新重试，或先查看「我的常听」~" : "暂时还没有全站播放记录，快点击任意音声成为第一名听众吧 🍊")
            : "你还没有播放记录，点击任意音声按钮就会自动上榜啦 🍊";
        buttonsWrap.appendChild(hint);
    }

    ranked.forEach((audio, idx) => {
        const count = getDisplayCount(audio, activeMode);
        buttonsWrap.appendChild(createVoiceButtonElement(audio, count > 0 ? idx : null, activeMode));
    });

    section.appendChild(header);
    section.appendChild(buttonsWrap);
    return section;
}

function updatePlayStatsHeader() {
    const globalEl = document.getElementById("globalPlayStats");
    const localEl = document.getElementById("localPlayStats");

    if (localEl) {
        localEl.textContent = `🎧 我听过 ${formatCount(localTotalPlays)} 次`;
    }

    if (globalEl) {
        if (!hasStatsApi()) {
            globalEl.classList.add("hidden");
        } else {
            globalEl.classList.remove("hidden");
            if (globalStatsLoaded) {
                globalEl.textContent = `🔥 全站播放 ${formatCount(globalTotalPlays)} 次`;
            } else if (globalStatsError) {
                globalEl.textContent = "🔥 全站播放 暂不可用";
            } else {
                globalEl.textContent = "🔥 全站播放 加载中...";
            }
        }
    }
}

function refreshButtonPlayBadges(statKeys = null) {
    const keySet = statKeys ? new Set(statKeys) : null;
    document.querySelectorAll(".category-btn").forEach(btn => {
        const statKey = btn.dataset.statKey;
        if (!statKey || (keySet && !keySet.has(statKey))) return;
        const audio = audioByUid.get(btn.dataset.uid);
        if (!audio) return;

        btn.title = getPlayCountTooltip(audio);
        const badge = btn.querySelector(".btn-play-count");
        if (!badge) return;

        const modeAttr = badge.dataset.countMode;
        const mode = modeAttr === "global" || modeAttr === "local" ? modeAttr : null;
        const val = getDisplayCount(audio, mode);
        badge.textContent = formatCount(val);
        badge.classList.toggle("hidden", val <= 0);
    });
}

async function fetchGlobalPlayStats() {
    updatePlayStatsHeader();
    if (!hasStatsApi()) return;

    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(`${getStatsApiBase()}/stats`, {
            method: "GET",
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (data && data.ok) {
            globalPlayCounts = data.counts || {};
            globalTotalPlays = Number(data.total) || 0;
            globalStatsLoaded = true;
            globalStatsError = false;
            updatePlayStatsHeader();
            renderAll();
        }
    } catch (_) {
        globalStatsError = true;
        updatePlayStatsHeader();
    }
}

function recordAudioPlay(audioData) {
    const key = audioData._statKey;
    if (!key) return;

    // 1. 个人本地统计（立即生效并持久化）
    localPlayCounts[key] = (Number(localPlayCounts[key]) || 0) + 1;
    localTotalPlays += 1;
    try {
        localStorage.setItem(STORAGE_KEYS.LOCAL_PLAYS, JSON.stringify(localPlayCounts));
        localStorage.setItem(STORAGE_KEYS.LOCAL_TOTAL_PLAYS, String(localTotalPlays));
    } catch (_) {}

    // 2. 全站云端统计（先乐观 +1，再 1.2 秒批量打包上报）
    if (hasStatsApi()) {
        globalPlayCounts[key] = (Number(globalPlayCounts[key]) || 0) + 1;
        globalTotalPlays += 1;
        pendingHitQueue.push(key);
        if (pendingHitQueue.length >= 15) {
            flushPendingHits(false);
        } else {
            clearTimeout(hitFlushTimer);
            hitFlushTimer = setTimeout(() => flushPendingHits(false), 1200);
        }
    }

    updatePlayStatsHeader();
    refreshButtonPlayBadges([key]);
}

function flushPendingHits(useBeacon = false) {
    clearTimeout(hitFlushTimer);
    hitFlushTimer = null;
    if (!hasStatsApi() || pendingHitQueue.length === 0) return;

    const batch = pendingHitQueue.splice(0, 20);
    const endpoint = `${getStatsApiBase()}/hit`;
    const payload = JSON.stringify({ ids: batch });

    if (useBeacon && navigator.sendBeacon) {
        try {
            const blob = new Blob([payload], { type: "application/json" });
            navigator.sendBeacon(endpoint, blob);
            return;
        } catch (_) {}
    }

    fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true
    })
        .then(res => (res.ok ? res.json() : null))
        .then(data => {
            if (!data || !data.ok) return;
            if (typeof data.total === "number") {
                globalTotalPlays = Math.max(globalTotalPlays, data.total);
            }
            const changedKeys = [];
            if (data.updated && typeof data.updated === "object") {
                for (const [k, v] of Object.entries(data.updated)) {
                    const num = Number(v) || 0;
                    globalPlayCounts[k] = Math.max(Number(globalPlayCounts[k]) || 0, num);
                    changedKeys.push(k);
                }
            }
            globalStatsLoaded = true;
            updatePlayStatsHeader();
            if (changedKeys.length > 0) {
                refreshButtonPlayBadges(changedKeys);
            }
        })
        .catch(() => {});
}


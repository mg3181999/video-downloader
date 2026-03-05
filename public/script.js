const socket = io();

// عناصر DOM
const urlInput = document.getElementById('urlInput');
const downloadType = document.getElementById('downloadType');
const formatSelect = document.getElementById('formatSelect');
const qualitySelect = document.getElementById('qualitySelect');
const fetchInfoBtn = document.getElementById('fetchInfoBtn');
const downloadBtn = document.getElementById('downloadBtn');
const cancelBtn = document.getElementById('cancelBtn');
const infoPanel = document.getElementById('infoPanel');
const mediaType = document.getElementById('mediaType');
const thumbnail = document.getElementById('thumbnail');
const title = document.getElementById('title');
const duration = document.getElementById('duration');
const playlistVideos = document.getElementById('playlistVideos');
const playlistItems = document.getElementById('playlistItems');
const progressSection = document.getElementById('progressSection');
const progressFill = document.getElementById('progressFill');
const progressPercent = document.getElementById('progressPercent');
const progressSpeed = document.getElementById('progressSpeed');
const batchProgress = document.getElementById('batchProgress');
const downloadLink = document.getElementById('downloadLink');
const historyList = document.getElementById('historyList');

// متغيرات الحالة
let currentMedia = null;
let currentDownloadId = null;
let history = JSON.parse(localStorage.getItem('downloadHistory')) || [];

// عرض سجل التحميلات
function renderHistory() {
    historyList.innerHTML = history.slice(-10).reverse().map(item => `
        <li>
            <span>${item.title.substring(0, 50)}...</span>
            <a href="${item.url}" target="_blank">تحميل</a>
        </li>
    `).join('');
}
renderHistory();

// طلب معلومات الوسائط
fetchInfoBtn.addEventListener('click', async () => {
    const urls = urlInput.value.trim().split('\n').filter(u => u.startsWith('http'));
    if (urls.length === 0) {
        alert('الرجاء إدخال رابط صحيح');
        return;
    }

    // إذا كان أكثر من رابط، نعتبره تحميل متعدد (لا نعرض معلومات مفصلة)
    if (urls.length > 1) {
        currentMedia = { type: 'batch', urls };
        mediaType.textContent = 'تحميل متعدد';
        infoPanel.style.display = 'block';
        title.textContent = `${urls.length} رابط`;
        thumbnail.style.display = 'none';
        duration.textContent = '';
        playlistVideos.style.display = 'none';
        qualitySelect.disabled = true;
        formatSelect.disabled = false; // سيتم تمكين اختيار الصيغة للتحويل
        downloadBtn.disabled = false;
        return;
    }

    // رابط واحد: جلب المعلومات
    try {
        fetchInfoBtn.disabled = true;
        fetchInfoBtn.textContent = 'جاري التحميل...';

        const res = await fetch('/api/info', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: urls[0] })
        });

        const data = await res.json();
        if (data.error) {
            alert(data.error);
            return;
        }

        currentMedia = data;
        infoPanel.style.display = 'block';
        thumbnail.style.display = 'block';

        if (data.type === 'playlist') {
            mediaType.textContent = 'قائمة تشغيل';
            title.textContent = data.title;
            thumbnail.src = data.videos[0]?.thumbnail || '';
            duration.textContent = `${data.videos.length} فيديو`;
            playlistVideos.style.display = 'block';
            playlistItems.innerHTML = data.videos.map(v => 
                `<li>${v.title} (${Math.floor(v.duration/60)}:${(v.duration%60).toString().padStart(2,'0')})</li>`
            ).join('');
            qualitySelect.disabled = true; // لا نحتاج لاختيار جودة للقائمة
        } else {
            mediaType.textContent = 'فيديو';
            title.textContent = data.title;
            thumbnail.src = data.thumbnail;
            const mins = Math.floor(data.duration / 60);
            const secs = data.duration % 60;
            duration.textContent = `المدة: ${mins}:${secs.toString().padStart(2, '0')}`;
            playlistVideos.style.display = 'none';

            // تعبئة خيارات الصيغ
            formatSelect.innerHTML = '<option value="">اختر الصيغة</option>';
            data.convertFormats.forEach(f => {
                const opt = document.createElement('option');
                opt.value = f.value;
                opt.textContent = f.label;
                formatSelect.appendChild(opt);
            });

            // تعبئة خيارات الجودة
            qualitySelect.innerHTML = '<option value="">اختر الجودة</option>';
            data.formats.forEach(f => {
                if (f.vcodec !== 'none' && f.ext === 'mp4') {
                    const opt = document.createElement('option');
                    opt.value = f.format_id;
                    opt.textContent = `${f.quality} (${f.ext}) ${f.filesize ? (f.filesize/1e6).toFixed(1)+'MB' : ''}`;
                    qualitySelect.appendChild(opt);
                }
            });
            qualitySelect.disabled = false;
        }

        formatSelect.disabled = false;
        downloadBtn.disabled = false;
    } catch (err) {
        alert('حدث خطأ في الاتصال');
    } finally {
        fetchInfoBtn.disabled = false;
        fetchInfoBtn.textContent = '🔍 عرض المعلومات';
    }
});

// بدء التحميل
downloadBtn.addEventListener('click', async () => {
    const urls = urlInput.value.trim().split('\n').filter(u => u.startsWith('http'));
    if (urls.length === 0) return;

    const type = downloadType.value;
    const convertTo = formatSelect.value || null;
    const quality = qualitySelect.value || null;

    let body = { type, convertTo, clientId: socket.id };

    if (currentMedia?.type === 'playlist') {
        // استخراج روابط الفيديو من القائمة
        body.playlistUrls = currentMedia.videos.map(v => v.url);
    } else if (urls.length > 1) {
        body.multipleUrls = urls;
    } else {
        body.url = urls[0];
        if (quality) body.format_id = quality;
    }

    // إظهار شريط التقدم
    progressSection.style.display = 'block';
    progressFill.style.width = '0%';
    progressPercent.textContent = '0%';
    progressSpeed.textContent = '';
    batchProgress.textContent = '';
    downloadLink.innerHTML = '';
    cancelBtn.style.display = 'inline-block';

    try {
        const res = await fetch('/api/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });

        const result = await res.json();
        if (result.error) {
            alert(result.error);
            progressSection.style.display = 'none';
            cancelBtn.style.display = 'none';
        }
    } catch (err) {
        alert('فشل بدء التحميل');
        progressSection.style.display = 'none';
        cancelBtn.style.display = 'none';
    }
});

// استقبال تحديثات التقدم
socket.on('progress', (data) => {
    currentDownloadId = data.downloadId;
    progressFill.style.width = data.percent + '%';
    progressPercent.textContent = data.percent + '%';
    if (data.speed) progressSpeed.textContent = `السرعة: ${data.speed}`;
    if (data.eta) progressSpeed.textContent += ` | ETA: ${data.eta}`;
});

socket.on('batchProgress', (data) => {
    batchProgress.textContent = `تم تحميل ${data.completed} من ${data.total}`;
    progressPercent.textContent = `${Math.round((data.completed/data.total)*100)}%`;
    progressFill.style.width = `${(data.completed/data.total)*100}%`;
});

socket.on('complete', (data) => {
    progressSection.style.display = 'none';
    cancelBtn.style.display = 'none';
    downloadLink.innerHTML = `<a href="${data.downloadUrl}" download>📥 تحميل الملف الآن</a>`;

    // إضافة إلى السجل
    const titleText = title.textContent || 'ملف';
    history.push({ title: titleText, url: data.downloadUrl, time: new Date().toISOString() });
    localStorage.setItem('downloadHistory', JSON.stringify(history.slice(-50)));
    renderHistory();
});

socket.on('error', (msg) => {
    alert(msg);
    progressSection.style.display = 'none';
    cancelBtn.style.display = 'none';
});

// إلغاء التحميل
cancelBtn.addEventListener('click', async () => {
    if (!currentDownloadId) return;
    await fetch('/api/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ downloadId: currentDownloadId })
    });
    cancelBtn.style.display = 'none';
    progressSection.style.display = 'none';
});

// عند تغيير نوع التحميل (فيديو/صوت) نحدث خيارات الصيغ
downloadType.addEventListener('change', () => {
    if (downloadType.value === 'audio') {
        // عرض صيغ الصوت فقط
        formatSelect.innerHTML = `
            <option value="mp3">MP3 (صوت)</option>
            <option value="wav">WAV (صوت)</option>
            <option value="aac">AAC (صوت)</option>
        `;
        qualitySelect.disabled = true;
    } else {
        // استعد الخيارات بناءً على آخر معلومات
        if (currentMedia?.formats) {
            formatSelect.innerHTML = '<option value="">اختر الصيغة</option>';
            currentMedia.convertFormats.forEach(f => {
                const opt = document.createElement('option');
                opt.value = f.value;
                opt.textContent = f.label;
                formatSelect.appendChild(opt);
            });
        }
    }
});

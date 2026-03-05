const express = require('express');
const { spawn } = require('child_process');
const fs = require('fs-extra');
const path = require('path');
const http = require('http');
const socketIo = require('socket.io');
const archiver = require('archiver');
const ffmpeg = require('fluent-ffmpeg');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const io = socketIo(server);

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static('public'));

// إنشاء المجلدات الضرورية
const tempDir = path.join(__dirname, 'temp');
const downloadsDir = path.join(__dirname, 'downloads');
fs.ensureDirSync(tempDir);
fs.ensureDirSync(downloadsDir);

// تخزين مؤقت لعمليات التحميل النشطة
const activeDownloads = new Map();

// التحقق من وجود الأدوات مع تحذير فقط
const checkDependencies = async () => {
    const check = (cmd) => {
        return new Promise(resolve => {
            const proc = spawn(cmd, ['--version']);
            proc.on('error', () => resolve(false));
            proc.on('close', code => resolve(code === 0));
        });
    };
    const ytDlpOk = await check('yt-dlp');
    const ffmpegOk = await check('ffmpeg');
    
    if (!ytDlpOk) {
        console.error('⚠️ yt-dlp غير مثبت. تحميل الفيديوهات لن يعمل.');
    } else {
        console.log('✅ yt-dlp مثبت.');
    }
    if (!ffmpegOk) {
        console.error('⚠️ ffmpeg غير مثبت. تحويل الصيغ لن يعمل.');
    } else {
        console.log('✅ ffmpeg مثبت.');
    }
    // لا نخرج من العملية، نكتفي بالتحذير
};

checkDependencies();

// تنظيف الملفات القديمة كل 30 دقيقة
setInterval(() => {
    const now = Date.now();
    fs.readdir(downloadsDir, (err, files) => {
        if (err) return;
        files.forEach(file => {
            const filePath = path.join(downloadsDir, file);
            fs.stat(filePath, (err, stats) => {
                if (err) return;
                if (now - stats.mtimeMs > 60 * 60 * 1000) {
                    fs.unlink(filePath, () => {});
                }
            });
        });
    });
}, 30 * 60 * 1000);

// نقطة النهاية لجلب المعلومات (تبقى كما هي)
app.post('/api/info', async (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'الرابط مطلوب' });

    const isPlaylist = url.includes('playlist') || url.includes('list=');
    const args = isPlaylist 
        ? ['--dump-json', '--flat-playlist', url]
        : ['--dump-json', url];

    const ytDlp = spawn('yt-dlp', args);
    let output = '';
    let errorOutput = '';

    ytDlp.stdout.on('data', data => output += data.toString());
    ytDlp.stderr.on('data', data => errorOutput += data.toString());

    ytDlp.on('close', (code) => {
        if (code !== 0) {
            console.error('yt-dlp error:', errorOutput);
            return res.status(500).json({ error: 'فشل جلب المعلومات. تأكد من الرابط.' });
        }

        try {
            if (isPlaylist) {
                const lines = output.trim().split('\n');
                const videos = lines.map(line => {
                    try { return JSON.parse(line); } catch { return null; }
                }).filter(v => v !== null);

                const playlistInfo = {
                    type: 'playlist',
                    title: videos[0]?.playlist_title || 'قائمة تشغيل',
                    videos: videos.map(v => ({
                        title: v.title,
                        url: v.url || v.webpage_url,
                        duration: v.duration,
                        thumbnail: v.thumbnail
                    }))
                };
                res.json(playlistInfo);
            } else {
                const info = JSON.parse(output);
                const formats = info.formats.map(f => ({
                    format_id: f.format_id,
                    quality: f.height ? f.height + 'p' : (f.format_note || 'audio'),
                    ext: f.ext,
                    filesize: f.filesize || f.filesize_approx || 0,
                    vcodec: f.vcodec || 'none',
                    acodec: f.acodec || 'none'
                }));

                const convertFormats = [
                    { value: 'mp4', label: 'MP4 (فيديو)' },
                    { value: 'mp3', label: 'MP3 (صوت)' },
                    { value: 'avi', label: 'AVI' },
                    { value: 'mkv', label: 'MKV' },
                    { value: 'mov', label: 'MOV' },
                    { value: 'wav', label: 'WAV (صوت)' },
                    { value: 'aac', label: 'AAC (صوت)' }
                ];

                res.json({
                    type: 'video',
                    title: info.title,
                    thumbnail: info.thumbnail,
                    duration: info.duration,
                    formats,
                    convertFormats
                });
            }
        } catch (e) {
            console.error('JSON parse error:', e);
            res.status(500).json({ error: 'خطأ في تحليل معلومات الفيديو.' });
        }
    });
});

// نقطة النهاية للتحميل (تبقى كما هي)
app.post('/api/download', (req, res) => {
    const { url, format_id, convertTo, type, multipleUrls, playlistUrls, clientId } = req.body;
    if (!clientId) return res.status(400).json({ error: 'معرف العميل مطلوب' });

    if (multipleUrls && multipleUrls.length > 0) {
        handleBatchDownload(multipleUrls, type, convertTo, clientId, res);
        return;
    }
    if (playlistUrls && playlistUrls.length > 0) {
        handlePlaylistDownload(playlistUrls, convertTo, clientId, res);
        return;
    }
    handleSingleDownload(url, format_id, convertTo, type, clientId, res);
});

// الدوال المساعدة (كما هي)
function handleSingleDownload(url, format_id, convertTo, type, clientId, res) {
    const fileName = `video_${Date.now()}.${convertTo || 'mp4'}`;
    const filePath = path.join(downloadsDir, fileName);
    const tempFilePath = path.join(tempDir, `temp_${Date.now()}.%(ext)s`);

    let args = ['-o', tempFilePath, '--newline'];
    if (type === 'audio' || ['mp3','wav','aac'].includes(convertTo)) {
        args.push('-x', '--audio-format', convertTo || 'mp3');
    } else {
        args.push('-f', format_id || 'best');
    }
    args.push(url);

    const ytDlp = spawn('yt-dlp', args);
    const downloadId = `${clientId}_${Date.now()}`;
    activeDownloads.set(downloadId, ytDlp);

    ytDlp.stderr.on('data', data => {
        const text = data.toString();
        const percentMatch = text.match(/(\d+\.?\d*)%/);
        if (percentMatch) {
            const percent = parseFloat(percentMatch[1]);
            io.to(clientId).emit('progress', {
                downloadId,
                percent,
                speed: text.match(/at (\S+)/)?.[1] || '',
                eta: text.match(/ETA (\S+)/)?.[1] || ''
            });
        }
    });

    ytDlp.on('close', async (code) => {
        activeDownloads.delete(downloadId);
        if (code !== 0) {
            io.to(clientId).emit('error', 'فشل التحميل. تأكد من الرابط.');
            return res.status(500).json({ error: 'فشل التحميل' });
        }

        const files = await fs.readdir(tempDir);
        const downloadedFile = files.find(f => f.startsWith(`temp_`));
        if (!downloadedFile) {
            return res.status(500).json({ error: 'لم يتم العثور على الملف المحمل' });
        }

        const tempPath = path.join(tempDir, downloadedFile);

        if (convertTo && !tempPath.endsWith(convertTo)) {
            const outputPath = path.join(downloadsDir, `converted_${Date.now()}.${convertTo}`);
            ffmpeg(tempPath)
                .toFormat(convertTo)
                .on('end', () => {
                    fs.unlink(tempPath);
                    io.to(clientId).emit('complete', { downloadUrl: `/downloads/${path.basename(outputPath)}` });
                    res.json({ downloadUrl: `/downloads/${path.basename(outputPath)}` });
                })
                .on('error', (err) => {
                    console.error('FFmpeg error:', err);
                    fs.unlink(tempPath);
                    io.to(clientId).emit('error', 'فشل تحويل الصيغة');
                    res.status(500).json({ error: 'فشل التحويل' });
                })
                .save(outputPath);
        } else {
            const finalPath = path.join(downloadsDir, fileName);
            await fs.move(tempPath, finalPath, { overwrite: true });
            io.to(clientId).emit('complete', { downloadUrl: `/downloads/${fileName}` });
            res.json({ downloadUrl: `/downloads/${fileName}` });
        }
    });
}

function handleBatchDownload(urls, type, convertTo, clientId, res) {
    const zipName = `batch_${Date.now()}.zip`;
    const zipPath = path.join(downloadsDir, zipName);
    const output = fs.createWriteStream(zipPath);
    const archive = archiver('zip', { zlib: { level: 9 } });

    archive.on('error', (err) => {
        console.error('Archive error:', err);
        io.to(clientId).emit('error', 'فشل إنشاء الملف المضغوط');
        res.status(500).json({ error: 'فشل إنشاء ZIP' });
    });

    archive.pipe(output);

    let completed = 0;
    let total = urls.length;
    let hasError = false;

    urls.forEach((url, index) => {
        const tempFileName = `batch_${Date.now()}_${index}.%(ext)s`;
        const tempFilePath = path.join(tempDir, tempFileName);
        const args = ['-o', tempFilePath, '--no-playlist'];
        if (type === 'audio' || (convertTo && ['mp3','wav','aac'].includes(convertTo))) {
            args.push('-x', '--audio-format', convertTo || 'mp3');
        } else {
            args.push('-f', 'best');
        }
        args.push(url);

        const proc = spawn('yt-dlp', args);
        proc.on('close', async (code) => {
            if (code !== 0) {
                hasError = true;
                io.to(clientId).emit('error', `فشل تحميل: ${url}`);
            } else {
                const files = await fs.readdir(tempDir);
                const downloaded = files.find(f => f.startsWith(`batch_${Date.now()}_${index}`));
                if (downloaded) {
                    const filePath = path.join(tempDir, downloaded);
                    archive.file(filePath, { name: `${index+1}_${downloaded}` });
                    await fs.unlink(filePath);
                }
            }
            completed++;
            io.to(clientId).emit('batchProgress', { completed, total });
            if (completed === total) {
                archive.finalize();
            }
        });
    });

    output.on('close', () => {
        if (!hasError) {
            io.to(clientId).emit('complete', { downloadUrl: `/downloads/${zipName}` });
            res.json({ downloadUrl: `/downloads/${zipName}` });
        } else {
            res.status(500).json({ error: 'بعض الروابط فشلت' });
        }
    });
}

function handlePlaylistDownload(playlistUrls, convertTo, clientId, res) {
    handleBatchDownload(playlistUrls, 'video', convertTo, clientId, res);
}

// إلغاء تحميل
app.post('/api/cancel', (req, res) => {
    const { downloadId } = req.body;
    const proc = activeDownloads.get(downloadId);
    if (proc) {
        proc.kill();
        activeDownloads.delete(downloadId);
        res.json({ success: true });
    } else {
        res.status(404).json({ error: 'لم يتم العثور على التحميل' });
    }
});

// خدمة الملفات
app.use('/downloads', express.static(downloadsDir));

// إدارة اتصالات Socket.io
io.on('connection', (socket) => {
    console.log('مستخدم متصل:', socket.id);
    socket.on('disconnect', () => {
        console.log('مستخدم مفصول:', socket.id);
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 الخادم يعمل على http://localhost:${PORT}`);
});

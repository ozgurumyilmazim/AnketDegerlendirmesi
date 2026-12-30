// Test Results JavaScript
// Test sonuçları yönetimi ve görüntüleme

// Global değişkenler
let testResultsTable = null;
let currentUser = null;
let allTestResults = [];
let filteredResults = [];
let lastViewedTestId = null; // Detay modalında görüntülenen son test ID'si
let currentEmailTest = null;
let cachedContactInfo = null;

// Send email modal helpers
async function getContactInfo() {
    if (cachedContactInfo !== null) return cachedContactInfo;
    cachedContactInfo = 'uzmanklinikpsikolog@selmaogulturk.com';
    try {
        if (window.MailTemplates && window.MailTemplates.loadSetting) {
            const value = await window.MailTemplates.loadSetting('contact_info', cachedContactInfo);
            if (value) cachedContactInfo = value;
        }
    } catch (_) {
        // Keep fallback.
    }
    return cachedContactInfo;
}

function hideSendEmailAlert() {
    const alertBox = document.getElementById('sendEmailAlert');
    if (alertBox) {
        alertBox.classList.add('d-none');
        alertBox.textContent = '';
    }
}

function showSendEmailAlert(message) {
    const alertBox = document.getElementById('sendEmailAlert');
    if (alertBox) {
        alertBox.textContent = message;
        alertBox.classList.remove('d-none');
    }
}

function openSendEmailModal(testId) {
    if (!currentUser || !currentUser.isAdmin) {
        showNotification('E-posta gönderme yetkisi yalnızca yöneticilere aittir.', 'error');
        return;
    }
    const test = allTestResults.find(t => t.id == testId);
    if (!test) {
        showNotification('Test bulunamadı.', 'error');
        return;
    }
    if (!window.MailService) {
        showNotification('E-posta servisi kullanılamıyor.', 'error');
        return;
    }
    if (!window.MailTemplates) {
        showNotification('Mektup şablonları yüklenemedi.', 'error');
        return;
    }

    currentEmailTest = test;
    hideSendEmailAlert();
    document.getElementById('sendEmailTestId').value = test.id;
    document.getElementById('sendEmailTo').value = (test.personalInfo && test.personalInfo.email) || '';

    const typeSelect = document.getElementById('sendEmailType');
    typeSelect.value = test.status === 'completed' ? 'result' : 'invite';

    new bootstrap.Modal(document.getElementById('sendEmailModal')).show();
    loadSendEmailTemplate();
}

async function loadSendEmailTemplate() {
    const test = currentEmailTest;
    if (!test || !window.MailTemplates) return;

    const type = document.getElementById('sendEmailType').value || 'invite';
    const template = await window.MailTemplates.load(type);
    const p = test.personalInfo || {};
    const contactInfo = await getContactInfo();
    const participantName = test.participantName ||
        [p.firstName, p.lastName].filter(Boolean).join(' ').trim();

    const variables = {
        AD_SOYAD: participantName || '',
        TCKN: p.tcNo || '',
        TEST_TARIHI: formatDate(test.completedAt || new Date().toISOString()),
        KURUM_ADI: p.institutionName || p.institutionCode || 'MMPI Psikolojik Değerlendirme Sistemi',
        SINAV_LINKI: window.location.origin + '/testebasla.html',
        SONUC_TARIHI: formatDate(new Date().toISOString()),
        PSIKOLOG_ADI: (currentUser && currentUser.name) || 'Psikolog',
        ILETISIM_BILGISI: contactInfo || ''
    };

    document.getElementById('sendEmailSubject').value =
        window.MailTemplates.render(template.subject, variables);
    document.getElementById('sendEmailBody').value =
        window.MailTemplates.render(template.body, variables);
}

async function sendParticipantEmail() {
    if (!currentUser || !currentUser.isAdmin) {
        showSendEmailAlert('E-posta gönderme yetkisi yalnızca yöneticilere aittir.');
        return;
    }
    const test = currentEmailTest;
    if (!test) return;

    hideSendEmailAlert();

    const to = document.getElementById('sendEmailTo').value.trim();
    const subject = document.getElementById('sendEmailSubject').value.trim();
    const body = document.getElementById('sendEmailBody').value;
    const submitBtn = document.getElementById('sendEmailSubmitBtn');

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
        showSendEmailAlert('Geçerli bir alıcı e-posta adresi giriniz.');
        return;
    }
    if (!subject) {
        showSendEmailAlert('E-posta konusu boş olamaz.');
        return;
    }
    if (!body || !body.trim()) {
        showSendEmailAlert('E-posta içeriği boş olamaz.');
        return;
    }
    if (!window.MailService) {
        showSendEmailAlert('E-posta servisi kullanılamıyor.');
        return;
    }

    const originalHtml = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin me-2"></i>Gönderiliyor...';

    try {
        const previousEmail = (test.personalInfo && test.personalInfo.email) || '';
        if (test.participantId && previousEmail !== to) {
            const { error } = await PG_API
                .from('participants')
                .eq('id', test.participantId)
                .update({ email: to });
            if (error) {
                const msg = typeof error === 'string' ? error : (error.message || 'Katılımcı e-postası güncellenemedi.');
                throw new Error('Katılımcı e-postası güncellenemedi: ' + msg);
            }
        }

        const emailType = document.getElementById('sendEmailType').value || 'invite';
        const emailMetaByType = {
            invite: {
                templateKey: 'invite',
                templateName: 'Davet Mektubu',
                purposeKey: 'participant_invite',
                purposeLabel: 'Katılımcı Davet Mektubu'
            },
            result: {
                templateKey: 'result',
                templateName: 'Sonuç Bildirimi',
                purposeKey: 'participant_result',
                purposeLabel: 'Katılımcı Sonuç Bildirimi'
            },
            reminder: {
                templateKey: 'reminder',
                templateName: 'Hatırlatma Mektubu',
                purposeKey: 'participant_reminder',
                purposeLabel: 'Katılımcı Hatırlatma Mektubu'
            }
        };
        const emailMeta = emailMetaByType[emailType] || emailMetaByType.invite;

        const html = window.MailTemplates
            ? window.MailTemplates.textToHtml(body)
            : undefined;
        await window.MailService.send({
            to,
            subject,
            text: body,
            ...(html ? { html } : {}),
            ...emailMeta
        });

        if (!test.personalInfo) test.personalInfo = {};
        test.personalInfo.email = to;

        if (test.participantId) {
            const completedAt = test.completedAt ? new Date(test.completedAt).toLocaleDateString('tr-TR') : '-';
            console.log('E-posta gönderildi:', { testId: test.id, to, completedAt });
        }

        const modalEl = document.getElementById('sendEmailModal');
        const modal = bootstrap.Modal.getInstance(modalEl);
        if (modal) modal.hide();

        showNotification('E-posta başarıyla gönderildi.', 'success');
    } catch (error) {
        console.error('E-posta gönderme hatası:', error);
        showSendEmailAlert('E-posta gönderilemedi: ' + (error?.message || error));
        showNotification('E-posta gönderilemedi.', 'error');
    } finally {
        submitBtn.disabled = false;
        submitBtn.innerHTML = originalHtml;
    }
}

// ─── Debug Yardımcısı ────────────────────────────────────────────────────────
// Admin ayarlar sayfasından (settings-debug.html) localStorage üzerinden
// kontrol edilir. Anahtar: 'debugMode'  Değer: 'true' | 'false'
function debugLog(label, data) {
    if (localStorage.getItem('debugMode') !== 'true') return;
    const ts = new Date().toISOString().substring(11, 23); // HH:MM:SS.mmm
    if (data !== undefined) {
        console.groupCollapsed(`%c[DEBUG ${ts}] ${label}`, 'color:#7c3aed;font-weight:bold;');
        console.log(data);
        console.groupEnd();
    } else {
        console.log(`%c[DEBUG ${ts}] ${label}`, 'color:#7c3aed;font-weight:bold;');
    }
}
// ─────────────────────────────────────────────────────────────────────────────

// Sayfa yüklendiğinde
document.addEventListener('DOMContentLoaded', async function() {
    // Kullanıcı kimlik doğrulaması
    const isAuthenticated = await checkAuthentication();
    if (!isAuthenticated) return;
    
    // Sayfa yetki kontrolü
    const hasPermission = await checkPagePermission('test-results');
    if (!hasPermission) return;
    
    // DataTable'ı başlat
    initializeDataTable();
    
    // Test sonuçlarını yükle
    loadTestResults();
    
    // Event listener'ları ayarla
    setupEventListeners();
    
    // Bugünün tarihini filtre alanlarına set et
    setDefaultDates();
});

// Kimlik doğrulama kontrolü
async function checkAuthentication() {
    try {
        // AuthService.getSession() returns { data: { session: { user: {...} } } }
        const { data: { session } } = await AuthService.getSession();
        
        if (session && session.user) {
            const userRole = await AuthService.getUserRole();
            const isAdmin = await AuthService.isAdmin();
            
            currentUser = {
                userId: session.user.id,
                email: session.user.email,
                name: session.user.name || session.user.email,
                role: userRole || session.user.role,
                isAdmin: isAdmin,
                loginTime: new Date().toISOString()
            };
            
            updateUserInfo();
            return true;
        }
        
        // JWT token yok veya süresi dolmuş — tekrar giriş gerekiyor
        console.warn('Session is null/expired, clearing login data and redirecting to login.html');
        sessionStorage.removeItem('adminLogin');
        localStorage.removeItem('adminLogin');
        if (typeof AuthService !== 'undefined' && AuthService.setToken) {
            AuthService.setToken(null);
        }
        window.location.href = 'login.html';
        return false;
        
    } catch (error) {
        console.error('Authentication kontrolü hatası:', error);
        sessionStorage.removeItem('adminLogin');
        localStorage.removeItem('adminLogin');
        if (typeof AuthService !== 'undefined' && AuthService.setToken) {
            AuthService.setToken(null);
        }
        window.location.href = 'login.html';
        return false;
    }
}

// Kullanıcı bilgilerini güncelle
function updateUserInfo() {
    if (currentUser) {
        document.getElementById('userName').textContent = currentUser.name;
        
        const initials = currentUser.name
            .split(' ')
            .map(name => name.charAt(0))
            .join('')
            .toUpperCase();
        
        document.getElementById('userInitials').textContent = initials;
    }
}

// DataTable'ı başlat
function initializeDataTable() {
    testResultsTable = $('#testResultsTable').DataTable({
        responsive: true,
        pageLength: 25,
        order: [[3, 'desc']], // Tarihe göre azalan sıralama
        language: {
            "decimal": ",",
            "thousands": ".",
            "info": "_TOTAL_ kayıttan _START_ - _END_ arası gösteriliyor",
            "infoEmpty": "Kayıt yok",
            "infoPostFix": "",
            "infoFiltered": "(_MAX_ kayıt içerisinden bulunan)",
            "lengthMenu": "Sayfada _MENU_ kayıt göster",
            "loadingRecords": "Yükleniyor...",
            "processing": "İşleniyor...",
            "search": "Ara:",
            "zeroRecords": "Eşleşen kayıt bulunamadı",
            "paginate": {
                "first": "İlk",
                "last": "Son",
                "next": "Sonraki",
                "previous": "Önceki"
            },
            "aria": {
                "sortAscending": ": artan sütun sıralamasını aktifleştir",
                "sortDescending": ": azalan sütun sıralamasını aktifleştir"
            }
        },
        columnDefs: [
            {
                targets: [0], // ID sütunu - gizle
                visible: false
            },
            {
                targets: [1, 2, 6], // Katılımcı, test türü, süre
                render: function(data, type, row) {
                    return type === 'display' ? escapeHtml(data) : data;
                }
            },
            {
                targets: [5], // Puan sütunu
                render: function(data, type, row) {
                    if (type === 'display' && data !== null) {
                        const numericScore = Number(data);
                        const scoreText = Number.isFinite(numericScore) ? numericScore : 0;
                        return `
                            <div class="d-flex align-items-center">
                                <span class="me-2">${escapeHtml(data)}</span>
                                <div class="score-bar">
                                    <div class="score-fill" style="width: ${scoreText}%; background: ${getScoreColor(scoreText)};"></div>
                                </div>
                            </div>
                        `;
                    }
                    return data;
                }
            },
            {
                targets: [4], // Durum sütunu
                render: function(data, type, row) {
                    if (type === 'display') {
                        return `<span class="status-badge status-${escapeHtml(data)}">${escapeHtml(getStatusText(data))}</span>`;
                    }
                    return data;
                }
            },
            {
                targets: [7], // İşlemler sütunu (test işlemleri)
                orderable: false,
                render: function(data, type, row) {
                    const testId = row[0];
                    return `
                        <div class="btn-group" role="group">
                            <button class="btn btn-sm btn-outline-primary action-btn" 
                                    onclick="viewTestDetail('${testId}')" title="Detayları Görüntüle">
                                <i class="fas fa-eye"></i>
                            </button>
                            ${currentUser && currentUser.role === 'admin' ? `
                                <button class="btn btn-sm btn-outline-danger action-btn" 
                                        onclick="deleteResult('${testId}')" title="Testi Sil">
                                    <i class="fas fa-trash"></i>
                                </button>
                            ` : ''}
                        </div>
                    `;
                }
            },
            {
                targets: [8], // Rapor sütunu
                orderable: false,
                render: function(data, type, row) {
                    const testId = row[0];
                    const reportBtnId = `reportBtn_${testId}`;
                    const reportDelBtnId = `reportDelBtn_${testId}`;
                    
                    setTimeout(async () => {
                        const btn = document.getElementById(reportBtnId);
                        const delBtn = document.getElementById(reportDelBtnId);
                        if (btn) {
                            try {
                                const { data: existingReport, error: reportError } = await PG_API
                                    .from('reports')
                                    .select('id')
                                    .eq('test_result_id', testId)
                                    .maybeSingle();
                                
                                if (reportError) {
                                    console.warn('Rapor kontrolü yapılamadı:', reportError);
                                    btn.innerHTML = '<i class="fas fa-file-alt"></i>';
                                    btn.title = 'Rapor Oluştur';
                                    btn.onclick = () => generateReport(testId);
                                    if (delBtn) delBtn.style.display = 'none';
                                } else if (existingReport) {
                                    btn.innerHTML = '<i class="fas fa-eye"></i>';
                                    btn.title = 'Raporu Görüntüle';
                                    btn.onclick = () => window.open(`../report.html?id=${existingReport.id}`, '_blank');
                                    if (delBtn) {
                                        delBtn.style.display = '';
                                        delBtn.onclick = () => deleteReport(existingReport.id, testId);
                                    }
                                } else {
                                    btn.innerHTML = '<i class="fas fa-file-alt"></i>';
                                    btn.title = 'Rapor Oluştur';
                                    btn.onclick = () => generateReport(testId);
                                    if (delBtn) delBtn.style.display = 'none';
                                }
                            } catch (error) {
                                btn.innerHTML = '<i class="fas fa-file-alt"></i>';
                                btn.title = 'Rapor Oluştur';
                                btn.onclick = () => generateReport(testId);
                                if (delBtn) delBtn.style.display = 'none';
                            }
                        }
                    }, 100);
                    
                    return `
                        <div class="btn-group" role="group">
                            <button id="${reportBtnId}" class="btn btn-sm btn-outline-success action-btn" 
                                    onclick="generateReport('${testId}')" title="Rapor Oluştur">
                                <i class="fas fa-file-alt"></i>
                            </button>
                            <button id="${reportDelBtnId}" class="btn btn-sm btn-outline-danger action-btn" 
                                    style="display:none" title="Raporu Sil">
                                <i class="fas fa-trash"></i>
                            </button>
                        </div>
                    `;
                }
            }
        ],
        drawCallback: function() {
            // Tablo çizildikten sonra tooltip'leri aktifleştir
            $('[title]').tooltip();
        }
    });
}

// Test sonuçlarını yükle
async function loadTestResults() {
    try {
        showLoading(true);
        
        // PG_API'den test sonuçlarını çek
        allTestResults = await getTestResults();
        
        // Tabloyu güncelle
        updateTable(allTestResults);
        
        // Toplam sayıyı güncelle
        updateResultsCount(allTestResults.length);
        
    } catch (error) {
        console.error('Test sonuçları yüklenirken hata:', error);
        showNotification('Test sonuçları yüklenirken hata oluştu.', 'error');
    } finally {
        showLoading(false);
    }
}

// Test sonuçlarını PG_API'den getir
async function getTestResults() {
    try {
        if (!PG_API) {
            console.error('PG_API bağlantısı mevcut değil');
            return [];
        }

        // Test sonuçlarını ve katılımcı bilgilerini çek
        const { data: testResults, error: testError } = await PG_API
            .from('test_results')
            .select('*')
            .order('created', { ascending: false });

        if (testError) {
            console.error('Test sonuçları çekilirken hata:', testError);
            return [];
        }

        // Katılımcı bilgilerini çek (gerekli alanlar)
        const { data: participants, error: participantError } = await PG_API
            .from('participants')
            .select('id, first_name, last_name, tc_no, email, age, gender, education, profession, institution_code, marital_status');

        if (participantError) {
            console.error('Katılımcı bilgileri çekilirken hata:', participantError);
            return [];
        }

        // Kurum bilgilerini çek
        const { data: institutions, error: instError } = await PG_API
            .from('institutions')
            .select('institution_code, institution_name');

        // Kurum adını bulmak için map oluştur
        const institutionsMap = {};
        if (!instError && institutions) {
            institutions.forEach(inst => {
                institutionsMap[inst.institution_code] = inst.institution_name;
            });
        }

        // Soru metinlerini çek
        const { data: questions, error: questionsError } = await PG_API
            .from('questions')
            .select('*');

        if (questionsError) {
            console.error('Sorular çekilirken hata:', questionsError);
            return [];
        }

        // Katılımcı bilgilerini hızlı erişim için map'e çevir
        const participantsMap = {};
        participants.forEach(participant => {
            participantsMap[participant.id] = participant;
        });

        // Soruları hızlı erişim için map'e çevir (hem question_number hem de id ile)
        const questionsMap = {};
        questions.forEach(question => {
            questionsMap[question.question_number] = question;
            questionsMap[question.id] = question; // UUID ile de erişim sağla
        });

        // Test sonuçlarını formatla
        const formattedResults = testResults.map(test => {
            const participant = participantsMap[test.participant_id];
            const participantName = participant 
                ? `${participant.first_name || ''} ${participant.last_name || ''}`.trim()
                : 'Bilinmeyen Katılımcı';

            // Test süresini hesapla
            let duration = 'Bilinmiyor';
            if (test.start_time && test.end_time) {
                const startTime = new Date(test.start_time);
                const endTime = new Date(test.end_time);
                const durationMs = endTime - startTime;
                const durationMinutes = Math.round(durationMs / (1000 * 60));
                duration = `${durationMinutes} dk`;
            }

            // Test tamamlanma oranından puan hesapla (geçici)
            let score = null;
            if (test.status === 'completed' && test.completed_questions && test.total_questions) {
                score = Math.round((test.completed_questions / test.total_questions) * 100);
            }

            return {
                id: test.id,
                participantName: participantName,
                testType: test.test_type || 'MMPI',
                completedAt: test.end_time || test.created,
                status: test.status || 'unknown',
                score: score,
                duration: duration,
                testAnswers: test.test_answers,
                sessionCode: test.session_code,
                completedQuestions: test.completed_questions,
                totalQuestions: test.total_questions,
                questionsMap: questionsMap,
                participantId: test.participant_id,
                personalInfo: participant ? {
                    firstName: participant.first_name,
                    lastName: participant.last_name,
                    tcNo: participant.tc_no,
                    email: participant.email || '',
                    age: participant.age,
                    gender: participant.gender,
                    education: participant.education,
                    profession: participant.profession,
                    institutionCode: participant.institution_code,
                    institutionName: institutionsMap[participant.institution_code] || '',
                    maritalStatus: participant.marital_status
                } : null
            };
        });

        return formattedResults;

    } catch (error) {
        console.error('Test sonuçları yüklenirken hata:', error);
        return [];
    }
}

// Tabloyu güncelle
function updateTable(results) {
    testResultsTable.clear();
    
    results.forEach(result => {
        testResultsTable.row.add([
            result.id,
            result.participantName,
            result.testType,
            formatDate(result.completedAt),
            result.status,
            result.score,
            result.duration,
            '' // İşlemler sütunu render fonksiyonunda doldurulacak
        ]);
    });
    
    testResultsTable.draw();
}

// Sonuç sayısını güncelle
function updateResultsCount(count) {
    document.getElementById('totalResultsCount').textContent = `${count} sonuç`;
}

// Event listener'ları ayarla
function setupEventListeners() {
    // Sidebar toggle fonksiyonları
    window.toggleSidebar = function() {
        const sidebar = document.getElementById('sidebar');
        sidebar.classList.toggle('show');
    };
    
    window.collapseSidebar = function() {
        const sidebar = document.getElementById('sidebar');
        const mainContent = document.getElementById('mainContent');
        
        sidebar.classList.toggle('collapsed');
        mainContent.classList.toggle('expanded');
    };
    
    // Logout fonksiyonu
    window.logout = async function() {
        if (confirm('Çıkış yapmak istediğinizden emin misiniz?')) {
            try {
                // PG_API'den çıkış yap
                if (typeof AuthService !== 'undefined' && AuthService.signOut) {
                    await AuthService.signOut();
                }
                
                // Local storage'ı temizle
                sessionStorage.removeItem('adminLogin');
                localStorage.removeItem('adminLogin');
                
                // Login sayfasına yönlendir
                window.location.href = 'login.html';
                
            } catch (error) {
                console.error('Çıkış hatası:', error);
                
                // Hata olsa bile local storage'ı temizle ve yönlendir
                sessionStorage.removeItem('adminLogin');
                localStorage.removeItem('adminLogin');
                window.location.href = 'login.html';
            }
        }
    };
    
    // Global fonksiyonları tanımla
    window.applyFilters = applyFilters;
    window.clearFilters = clearFilters;
    window.exportResults = exportResults;
    window.viewTestDetail = viewTestDetail;
    window.generateReport = generateReport;
    window.downloadResult = downloadResult;
    window.deleteResult = deleteResult;

    // Send email modal events
    const sendEmailType = document.getElementById('sendEmailType');
    if (sendEmailType) {
        sendEmailType.addEventListener('change', loadSendEmailTemplate);
    }
    const sendEmailSubmitBtn = document.getElementById('sendEmailSubmitBtn');
    if (sendEmailSubmitBtn) {
        sendEmailSubmitBtn.addEventListener('click', sendParticipantEmail);
    }
    const sendEmailModal = document.getElementById('sendEmailModal');
    if (sendEmailModal) {
        sendEmailModal.addEventListener('hidden.bs.modal', function () {
            currentEmailTest = null;
        });
    }
    
    // Enter tuşu ile filtreleme
    const filterInputs = ['filterName', 'filterDateFrom', 'filterDateTo', 'filterInstitutionCode', 'filterInstitutionName'];
    filterInputs.forEach(inputId => {
        const input = document.getElementById(inputId);
        if (input) {
            input.addEventListener('keypress', function(e) {
                if (e.key === 'Enter') {
                    applyFilters();
                }
            });
        }
    });
}

// Varsayılan tarihleri ayarla
function setDefaultDates() {
    const today = new Date();
    
    // Başlangıç tarihi boş bırakılıyor
    document.getElementById('filterDateFrom').value = '';
    document.getElementById('filterDateTo').value = formatDateForInput(today);
}

// Filtreleri uygula
function applyFilters() {
    const name = (document.getElementById('filterName')?.value || '').trim().toLowerCase();
    const dateFrom = document.getElementById('filterDateFrom').value;
    const dateTo = document.getElementById('filterDateTo').value;
    const institutionCode = (document.getElementById('filterInstitutionCode')?.value || '').trim().toLowerCase();
    const institutionName = (document.getElementById('filterInstitutionName')?.value || '').trim().toLowerCase();
    const status = document.getElementById('filterStatus')?.value;
    
    filteredResults = allTestResults.filter(result => {
        // Ad soyad filtresi - gelişmiş arama
        if (name) {
            const nm = (result.participantName || '').toLowerCase();
            const searchWords = name.split(/\s+/).filter(word => word.length > 0);
            const nameMatches = searchWords.every(word => nm.includes(word));
            if (!nameMatches) return false;
        }
        
        // Tarih filtresi
        if (dateFrom || dateTo) {
            const resultDate = new Date(result.completedAt);
            
            if (dateFrom && resultDate < new Date(dateFrom)) return false;
            if (dateTo && resultDate > new Date(dateTo + ' 23:59:59')) return false;
        }
        
        // Kurum kodu filtresi (içeren)
        if (institutionCode) {
            const code = (result.personalInfo?.institutionCode || '').toLowerCase();
            if (!code.includes(institutionCode)) return false;
        }
        // Kurum adı filtresi (içeren)
        if (institutionName) {
            const name = (result.personalInfo?.institutionName || '').toLowerCase();
            if (!name.includes(institutionName)) return false;
        }
        
        // Test Durumu filtresi
        if (status) {
            if (result.status !== status) return false;
        }
        
        return true;
    });
    
    updateTable(filteredResults);
    updateResultsCount(filteredResults.length);
    
    showNotification(`${filteredResults.length} sonuç bulundu.`, 'success');
}

// Filtreleri temizle
function clearFilters() {
    if (document.getElementById('filterName')) document.getElementById('filterName').value = '';
    document.getElementById('filterDateFrom').value = '';
    document.getElementById('filterDateTo').value = '';
    if (document.getElementById('filterInstitutionCode')) document.getElementById('filterInstitutionCode').value = '';
    if (document.getElementById('filterInstitutionName')) document.getElementById('filterInstitutionName').value = '';
    if (document.getElementById('filterStatus')) document.getElementById('filterStatus').value = '';
    
    updateTable(allTestResults);
    updateResultsCount(allTestResults.length);
    
    showNotification('Filtreler temizlendi.', 'info');
}

// Sonuçları Excel'e aktar
function exportResults() {
    const dataToExport = filteredResults.length > 0 ? filteredResults : allTestResults;
    
    if (dataToExport.length === 0) {
        showNotification('Aktarılacak veri bulunamadı.', 'warning');
        return;
    }
    
    // CSV formatında veri hazırla
    const headers = ['ID', 'Katılımcı', 'Test Türü', 'Tarih', 'Durum', 'Puan', 'Süre'];
    const csvContent = [headers.join(',')];
    
    dataToExport.forEach(result => {
        const row = [
            result.id,
            `"${result.participantName}"`,
            result.testType,
            formatDate(result.completedAt),
            getStatusText(result.status),
            result.score || 'N/A',
            result.duration
        ];
        csvContent.push(row.join(','));
    });
    
    // Dosyayı indir
    const blob = new Blob([csvContent.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const link = document.createElement('a');
    const url = URL.createObjectURL(blob);
    
    link.setAttribute('href', url);
    link.setAttribute('download', `mmpi_test_sonuclari_${formatDateForFilename(new Date())}.csv`);
    link.style.visibility = 'hidden';
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    
    showNotification('Veriler başarıyla aktarıldı.', 'success');
}

// Test detayını görüntüle
async function viewTestDetail(testId) {
    const test = allTestResults.find(t => t.id == testId);
    
    if (!test) {
        showNotification('Test bulunamadı.', 'error');
        return;
    }
    // Detay modalından Rapor Oluştur'a basıldığında kullanmak için sakla
    lastViewedTestId = testId;
    
    // Bu test için rapor var mı kontrol et
    let hasReport = false;
    let reportId = null;
    const { data: existingReport, error: reportError } = await PG_API
        .from('reports')
        .select('id')
        .eq('test_result_id', testId)
        .maybeSingle();
    
    if (existingReport) {
        hasReport = true;
        reportId = existingReport.id;
    }
    
    if (reportError) {
        console.warn('Rapor kontrolü yapılamadı:', reportError);
    }

    const answers = test.testAnswers || {};
    let trueCount = 0, falseCount = 0, dontKnowCount = test.dontKnowCount || 0;

    Object.values(answers).forEach(val => {
        if (val === 'Doğru') trueCount++;
        else if (val === 'Yanlış') falseCount++;
        else if (val === 'Bilmiyorum') dontKnowCount++;
    });
    
    const totalQuestions = 567; // MMPI için standart
    const answeredCount = trueCount + falseCount + dontKnowCount;
    const unansweredCount = totalQuestions - answeredCount;

    const p = test.personalInfo || {};
    const modalContent = document.getElementById('testDetailContent');
    modalContent.innerHTML = `
        <div class="row g-3 mb-4">
            <div class="col-md-6">
                <div class="card bg-light border-0 p-3 h-100">
                    <h6 class="text-primary fw-bold mb-3"><i class="fas fa-id-card me-2"></i>Katılımcı Bilgileri</h6>
                    <p class="mb-1"><strong>Ad Soyad:</strong> ${escapeHtml(test.participantName || '')}</p>
                    <p class="mb-1"><strong>TC No:</strong> ${escapeHtml(p.tcNo || '-')}</p>
                    <p class="mb-1"><strong>E-posta:</strong> <span id="testDetailEmail">${escapeHtml(p.email || '-')}</span></p>
                    <p class="mb-1"><strong>Yaş / Cinsiyet:</strong> ${escapeHtml(p.age || '-')} / ${p.gender === 'erkek' ? 'Erkek' : (p.gender === 'kadin' ? 'Kadın' : '-')}</p>
                    <p class="mb-1"><strong>Meslek / Eğitim:</strong> ${escapeHtml(p.profession || '-')} / ${escapeHtml(p.education || '-')}</p>
                    <p class="mb-0"><strong>Kurum:</strong> ${escapeHtml(p.institutionName || '-')} (${escapeHtml(p.institutionCode || '-')})</p>
                </div>
            </div>
            <div class="col-md-6">
                <div class="card bg-light border-0 p-3 h-100">
                    <h6 class="text-success fw-bold mb-3"><i class="fas fa-clock me-2"></i>Test Oturum Bilgileri</h6>
                    <p class="mb-1"><strong>Durum:</strong> <span class="status-badge status-${escapeHtml(test.status)}">${escapeHtml(getStatusText(test.status))}</span></p>
                    ${(test.status === 'in_progress' || test.status === 'started') ? `
                        <p class="mb-1"><strong>Oturum Kodu:</strong> 
                            <span id="sessionCodeSpan" style="filter: blur(4px); user-select: none;">${escapeHtml(test.sessionCode || '-')}</span>
                            <button class="btn btn-sm btn-outline-secondary ms-2" onclick="document.getElementById('sessionCodeSpan').style.filter='none'; this.style.display='none';">Kodu Gör</button>
                        </p>
                        <p class="mb-1 text-danger"><strong>Cevaplanmayan Soru:</strong> ${unansweredCount}</p>
                    ` : ''}
                    <p class="mb-1"><strong>Test Türü:</strong> ${escapeHtml(test.testType || 'MMPI')}</p>
                    <p class="mb-1"><strong>Tamamlanma Tarihi:</strong> ${escapeHtml(formatDate(test.completedAt))}</p>
                    <p class="mb-0"><strong>Geçen Süre:</strong> ${escapeHtml(test.duration || '-')}</p>
                </div>
            </div>
        </div>

        <div class="card border-0 shadow-sm p-3 mb-3">
            <h6 class="fw-bold mb-3"><i class="fas fa-chart-pie me-2"></i>Cevap Dağılımı ve Puan Bilgisi</h6>
            <div class="row text-center">
                <div class="col-md-3 col-6 mb-2">
                    <div class="p-2 border rounded bg-success bg-opacity-10">
                        <span class="d-block text-success fw-bold fs-4">${trueCount}</span>
                        <small class="text-muted">Doğru</small>
                    </div>
                </div>
                <div class="col-md-3 col-6 mb-2">
                    <div class="p-2 border rounded bg-danger bg-opacity-10">
                        <span class="d-block text-danger fw-bold fs-4">${falseCount}</span>
                        <small class="text-muted">Yanlış</small>
                    </div>
                </div>
                <div class="col-md-3 col-6 mb-2">
                    <div class="p-2 border rounded bg-warning bg-opacity-10">
                        <span class="d-block text-warning fw-bold fs-4">${dontKnowCount}</span>
                        <small class="text-muted">Bilmiyorum</small>
                    </div>
                </div>
                <div class="col-md-3 col-6 mb-2">
                    <div class="p-2 border rounded bg-primary bg-opacity-10">
                        <span class="d-block text-primary fw-bold fs-4">${escapeHtml(test.score || 'N/A')}</span>
                        <small class="text-muted">Puan</small>
                    </div>
                </div>
            </div>
        </div>
    `;

    // Test Cevaplarını Göster butonunu ayarla
    const viewAnswersBtn = document.getElementById('testDetailViewAnswersBtn');
    if (viewAnswersBtn) {
        viewAnswersBtn.style.display = 'inline-block';
        viewAnswersBtn.onclick = function() {
            const detailModalEl = document.getElementById('testDetailModal');
            const detailModalInstance = bootstrap.Modal.getInstance(detailModalEl);
            if (detailModalInstance) {
                detailModalInstance.hide();
            }
            openAnswersModal(test);
        };
    }

    // Wire up the send email button (admin only)
    const sendEmailBtn = document.getElementById('testDetailSendEmailBtn');
    if (sendEmailBtn) {
        if (currentUser && currentUser.isAdmin) {
            sendEmailBtn.style.display = 'inline-block';
            sendEmailBtn.onclick = function () {
                openSendEmailModal(testId);
            };
        } else {
            sendEmailBtn.style.display = 'none';
            sendEmailBtn.onclick = null;
        }
    }
    
    // Rapor butonunu güncelle
    const reportBtn = document.getElementById('testDetailGenerateReportBtn');
    const reportDelBtn = document.getElementById('testDetailDeleteReportBtn');
    if (hasReport) {
        reportBtn.innerHTML = '<i class="fas fa-eye me-2"></i>Raporu Görüntüle';
        reportBtn.onclick = () => {
            window.open(`../report.html?id=${reportId}`, '_blank');
        };
        if (reportDelBtn) {
            reportDelBtn.style.display = '';
            reportDelBtn.onclick = () => deleteReport(reportId, testId, true);
        }
    } else {
        reportBtn.innerHTML = '<i class="fas fa-file-alt me-2"></i>Rapor Oluştur';
        reportBtn.onclick = () => generateReport(testId);
        if (reportDelBtn) reportDelBtn.style.display = 'none';
    }
    
    const modal = new bootstrap.Modal(document.getElementById('testDetailModal'));
    modal.show();
}

// Rapor oluştur
// MMPI Puanlama Fonksiyonu
async function calculateMMPIScores(testAnswers, scoringKeys, gender) {
    // Cevapları soru numarasına göre organize et
    const answersMap = {};
    testAnswers.forEach(answer => {
        answersMap[answer.question_number] = answer.answer;
    });
    
    // Scoring keys'leri ölçeğe göre organize et
    const scaleKeys = {};
    scoringKeys.forEach(key => {
        if (!scaleKeys[key.scale_name]) {
            scaleKeys[key.scale_name] = [];
        }
        scaleKeys[key.scale_name].push({
            question: key.question_number,
            scoringAnswer: key.scoring_answer
        });
    });
    
    // Cevapları normalize etmek için yardımcı fonksiyon (Türkçe karakter sorununu çözer)
    const normalizeAnswer = (ans) => {
        if (!ans) return '';
        return ans.toString().toLowerCase()
            .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g')
            .replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c')
            .trim();
    };

    // Ham puanları hesapla
    const rawScores = {};
    if (typeof debugLog === 'function') debugLog('Ham puan hesaplaması başlatıldı');
    Object.keys(scaleKeys).forEach(scaleName => {
        let score = 0;
        const correctAnswers = []; // Debug için
        const detailedCheck = []; // Debug için detaylı analiz
        
        scaleKeys[scaleName].forEach(item => {
            const userAnswer = answersMap[item.question];
            const normUser = normalizeAnswer(userAnswer);
            const normExpected = normalizeAnswer(item.scoringAnswer);
            
            // Normalize edilmiş hallerini karşılaştır
            const isMatch = (normUser === normExpected) && normUser !== '';
            
            detailedCheck.push({
                soru: item.question,
                beklenenCevap: item.scoringAnswer,
                kullaniciCevabi: userAnswer,
                eslesti: isMatch
            });

            if (isMatch) {
                score++;
                correctAnswers.push(item.question);
            }
        });
        rawScores[scaleName] = score;
        if (typeof debugLog === 'function') {
            debugLog(`Ölçek [${scaleName}] ham puanı: ${score}`, { 
                beklenenCevapSayisi: scaleKeys[scaleName].length, 
                eslesenSorular: correctAnswers,
                // Sadece L, F, K gibi temel ölçeklerde çok yer kaplamaması için detayı da ekleyelim
                detayliAnaliz: detailedCheck 
            });
        }
    });
    
    // Cinsiyet normalizasyonu (TR/EN)
    const normalizedGender = (gender || '').toString().toLowerCase();
    const isMale = normalizedGender === 'male' || normalizedGender === 'erkek';
    const isFemale = normalizedGender === 'female' || normalizedGender === 'kadın' || normalizedGender === 'kadin';

    // Cinsiyet için Mf ölçeğini ayarla
    if (isMale && rawScores['Mf_Male'] !== undefined) {
        rawScores['Mf'] = rawScores['Mf_Male'];
        delete rawScores['Mf_Male'];
        delete rawScores['Mf_Female'];
    } else if (isFemale && rawScores['Mf_Female'] !== undefined) {
        rawScores['Mf'] = rawScores['Mf_Female'];
        delete rawScores['Mf_Male'];
        delete rawScores['Mf_Female'];
    }
    
    // K düzeltmesi uygula (veritabanından parametreler kullanarak)
    const kScore = rawScores['K'] || 0;
    const kCorrectedScores = { ...rawScores };
    
    try {
        // K düzeltme parametrelerini veritabanından al
        const { data: kParams, error: kError } = await PG_API
            .from('t_score_params')
            .select('scale_name, k_correction')
            .eq('gender', isMale ? 'male' : 'female');
            
        if (kError) {
            console.error('K düzeltme parametreleri alınırken hata:', kError);
            // Hata durumunda varsayılan katsayıları kullan
            const kCorrections = {
                'Hs': 0.5,
                'Pd': 0.4,
                'Pt': 1.0,
                'Sc': 1.0,
                'Ma': 0.2
            };
            Object.keys(kCorrections).forEach(scale => {
                if (kCorrectedScores[scale] !== undefined) {
                    const addition = Math.round(kScore * kCorrections[scale]);
                    kCorrectedScores[scale] += addition;
                    if (typeof debugLog === 'function') {
                        debugLog(`K düzeltmesi (varsayılan) uygulandı: [${scale}]`, {
                            katsayi: kCorrections[scale], eklenen: addition, yeniPuan: kCorrectedScores[scale]
                        });
                    }
                }
            });
        } else {
            // Veritabanından alınan parametreleri kullan
            kParams.forEach(param => {
                const scale = param.scale_name;
                const kCoef = Number(param.k_correction || 0);
                if (kCorrectedScores[scale] !== undefined && kCoef !== 0) {
                    const addition = Math.round(kScore * kCoef);
                    kCorrectedScores[scale] += addition;
                    if (typeof debugLog === 'function') {
                        debugLog(`K düzeltmesi (DB) uygulandı: [${scale}]`, {
                            katsayi: kCoef, eklenen: addition, yeniPuan: kCorrectedScores[scale]
                        });
                    }
                }
            });
        }
    } catch (error) {
        console.error('K düzeltmesi hesaplamasında hata:', error);
        // Hata durumunda varsayılan katsayıları kullan
        const kCorrections = {
            'Hs': 0.5,
            'Pd': 0.4,
            'Pt': 1.0,
            'Sc': 1.0,
            'Ma': 0.2
        };
        Object.keys(kCorrections).forEach(scale => {
            if (kCorrectedScores[scale] !== undefined) {
                const addition = Math.round(kScore * kCorrections[scale]);
                kCorrectedScores[scale] += addition;
                if (typeof debugLog === 'function') {
                    debugLog(`K düzeltmesi (hata/varsayılan) uygulandı: [${scale}]`, {
                        katsayi: kCorrections[scale], eklenen: addition, yeniPuan: kCorrectedScores[scale]
                    });
                }
            }
        });
    }
    
    // T-skorlarını hesapla
    const tScores = {};
    const genderKey = isMale ? 'male' : 'female';

    // Sabit T-skor parametreleri (t_score_params tablosu yoksa kullanılır)
    const FALLBACK_T_PARAMS = {
        'male': {
            'L':  { mean: 6.45, sd: 2.74 }, 'F':  { mean: 8.30, sd: 4.62 },
            'K':  { mean: 13.98, sd: 4.65 }, 'Hs': { mean: 13.19, sd: 4.07 },
            'D':  { mean: 20.63, sd: 4.76 }, 'Hy': { mean: 19.31, sd: 4.71 },
            'Pd': { mean: 22.22, sd: 4.45 }, 'Mf': { mean: 29.21, sd: 3.82 },
            'Pa': { mean: 11.12, sd: 4.03 }, 'Pt': { mean: 27.90, sd: 6.30 },
            'Sc': { mean: 29.82, sd: 9.05 }, 'Ma': { mean: 19.96, sd: 4.40 },
            'Si': { mean: 25.86, sd: 7.97 }
        },
        'female': {
            'L':  { mean: 6.00, sd: 2.25 }, 'F':  { mean: 9.38, sd: 5.16 },
            'K':  { mean: 11.82, sd: 3.80 }, 'Hs': { mean: 15.89, sd: 4.88 },
            'D':  { mean: 23.86, sd: 5.08 }, 'Hy': { mean: 18.12, sd: 5.31 },
            'Pd': { mean: 22.84, sd: 4.51 }, 'Mf': { mean: 32.98, sd: 3.67 },
            'Pa': { mean: 11.93, sd: 4.17 }, 'Pt': { mean: 29.20, sd: 6.59 },
            'Sc': { mean: 31.06, sd: 8.20 }, 'Ma': { mean: 19.72, sd: 4.36 },
            'Si': { mean: 29.88, sd: 7.52 }
        }
    };

    function calcTScore(raw, mean, sd) {
        if (!sd || Number(sd) === 0) return 50;
        return Math.round(50 + 10 * (raw - mean) / sd);
    }

    function applyParamsToTScores(paramsByScale) {
        if (typeof debugLog === 'function') debugLog('T-skor hesaplaması (Parametrik) başlatıldı');
        Object.keys(kCorrectedScores).forEach(scale => {
            const raw = kCorrectedScores[scale];
            const p = paramsByScale && paramsByScale[scale];
            if (p && p.sd && Number(p.sd) !== 0) {
                tScores[scale] = calcTScore(raw, Number(p.mean_m), Number(p.sd));
                if (typeof debugLog === 'function') debugLog(`T-skor [${scale}] (DB): ${tScores[scale]}`, { raw, mean: p.mean_m, sd: p.sd });
            } else {
                const fallback = FALLBACK_T_PARAMS[genderKey] && FALLBACK_T_PARAMS[genderKey][scale];
                if (fallback) {
                    tScores[scale] = calcTScore(raw, fallback.mean, fallback.sd);
                    if (typeof debugLog === 'function') debugLog(`T-skor [${scale}] (Varsayılan): ${tScores[scale]}`, { raw, mean: fallback.mean, sd: fallback.sd });
                } else {
                    console.warn(`${scale} için T-skor parametresi bulunamadı, raw: ${raw}`);
                    tScores[scale] = 50;
                    if (typeof debugLog === 'function') debugLog(`T-skor [${scale}] (BULUNAMADI): 50`, { raw });
                }
            }
        });
    }

    try {
        // Önce t_score_params tablosunu dene (formül bazlı)
        const { data: tScoreParams, error: paramsError } = await PG_API
            .from('t_score_params')
            .select('scale_name, mean_m, sd')
            .eq('gender', genderKey);

        if (!paramsError && tScoreParams && tScoreParams.length > 0) {
            const paramsByScale = {};
            tScoreParams.forEach(p => { paramsByScale[p.scale_name] = p; });
            applyParamsToTScores(paramsByScale);
        } else {
            // t_score_params başarısız → t_score_norms tablosunu dene (lookup bazlı)
            if (paramsError) console.warn('t_score_params alınamadı:', paramsError);
            const { data: tScoreNorms, error: normsError } = await PG_API
                .from('t_score_norms')
                .select('scale_name, raw_score, t_score')
                .eq('gender', genderKey);

            if (!normsError && tScoreNorms && tScoreNorms.length > 0) {
                const normsMap = {};
                tScoreNorms.forEach(n => {
                    if (!normsMap[n.scale_name]) normsMap[n.scale_name] = {};
                    normsMap[n.scale_name][n.raw_score] = n.t_score;
                });
                Object.keys(kCorrectedScores).forEach(scale => {
                    const raw = kCorrectedScores[scale];
                    if (normsMap[scale] && normsMap[scale][raw] !== undefined) {
                        tScores[scale] = normsMap[scale][raw];
                        if (typeof debugLog === 'function') debugLog(`T-skor [${scale}] (Norm Tablosu, Tam Eşleşme): ${tScores[scale]}`, { raw });
                    } else if (normsMap[scale]) {
                        const keys = Object.keys(normsMap[scale]);
                        let closest = keys[0];
                        let minDiff = Math.abs(Number(closest) - raw);
                        keys.forEach(r => {
                            const d = Math.abs(Number(r) - raw);
                            if (d < minDiff) { minDiff = d; closest = r; }
                        });
                        tScores[scale] = normsMap[scale][closest];
                        if (typeof debugLog === 'function') debugLog(`T-skor [${scale}] (Norm Tablosu, Yakın Eşleşme): ${tScores[scale]}`, { raw, bulunanEnYakin: closest });
                    } else {
                        const fb = FALLBACK_T_PARAMS[genderKey] && FALLBACK_T_PARAMS[genderKey][scale];
                        tScores[scale] = fb ? calcTScore(raw, fb.mean, fb.sd) : 50;
                        if (typeof debugLog === 'function') debugLog(`T-skor [${scale}] (Norm Tablosunda Yok, Fallback): ${tScores[scale]}`, { raw });
                    }
                });
            } else {
                // Her iki tablo da yok/boş → hardcoded fallback kullan
                if (normsError) console.warn('t_score_norms alınamadı:', normsError);
                applyParamsToTScores(null);
            }
        }
    } catch (error) {
        console.error('T-skor hesaplamasında hata:', error);
        // Hata durumunda hardcoded fallback
        applyParamsToTScores(null);
    }
    
    // Yorumları oluştur
    const interpretations = generateInterpretations(tScores);
    
    // Geçerlilik değerlendirmesi
    const validityAssessment = assessValidity(tScores);
    
    // Özet ve öneriler
    const summary = generateSummary(tScores, interpretations);
    const recommendations = generateRecommendations(tScores, interpretations);
    
    return {
        rawScores,
        tScores,
        interpretations,
        validityAssessment,
        summary,
        recommendations
    };
}

// Yorumlama fonksiyonu
function generateInterpretations(tScores) {
    const interpretations = {};
    
    Object.keys(tScores).forEach(scale => {
        const score = tScores[scale];
        let interpretation = '';
        
        if (score >= 65) {
            interpretation = 'Yüksek - Klinik olarak anlamlı';
        } else if (score >= 60) {
            interpretation = 'Orta-Yüksek - Dikkat edilmesi gereken';
        } else if (score >= 40) {
            interpretation = 'Normal aralık';
        } else {
            interpretation = 'Düşük';
        }
        
        interpretations[scale] = interpretation;
    });
    
    return interpretations;
}

// Geçerlilik değerlendirmesi
function assessValidity(tScores) {
    const validity = {
        isValid: true,
        warnings: []
    };
    
    if (tScores['L'] > 70) {
        validity.warnings.push('L ölçeği yüksek - Aşırı sosyal istenirlik');
    }
    
    if (tScores['F'] > 80) {
        validity.warnings.push('F ölçeği çok yüksek - Profil geçersiz olabilir');
        validity.isValid = false;
    } else if (tScores['F'] > 70) {
        validity.warnings.push('F ölçeği yüksek - Dikkatli yorumlama gerekli');
    }
    
    if (tScores['K'] > 70) {
        validity.warnings.push('K ölçeği yüksek - Savunuculuk');
    }
    
    return validity;
}

// Özet oluşturma
function generateSummary(tScores, interpretations) {
    const elevatedScales = Object.keys(tScores)
        .filter(scale => !['L', 'F', 'K'].includes(scale) && tScores[scale] >= 65)
        .sort((a, b) => tScores[b] - tScores[a]);
    
    if (elevatedScales.length === 0) {
        return 'MMPI profili normal sınırlar içerisindedir. Klinik olarak anlamlı yükselme gözlenmemektedir.';
    }
    
    const scaleNames = {
        'Hs': 'Hipokondriazis',
        'D': 'Depresyon',
        'Hy': 'Histeri',
        'Pd': 'Psikopati',
        'Mf': 'Maskülinite-Femininite',
        'Pa': 'Paranoya',
        'Pt': 'Psikasteni',
        'Sc': 'Şizofreni',
        'Ma': 'Hipomani',
        'Si': 'Sosyal İçedönüklük'
    };
    
    const elevatedNames = elevatedScales.map(scale => scaleNames[scale] || scale);
    
    return `MMPI profilinde ${elevatedNames.join(', ')} ölçek(ler)inde klinik olarak anlamlı yükselme gözlenmektedir.`;
}

// Öneriler oluşturma
function generateRecommendations(tScores, interpretations) {
    const recommendations = [];
    
    const elevatedScales = Object.keys(tScores)
        .filter(scale => !['L', 'F', 'K'].includes(scale) && tScores[scale] >= 65);
    
    if (elevatedScales.length === 0) {
        recommendations.push('Rutin psikolojik takip önerilir.');
        return recommendations;
    }
    
    if (elevatedScales.includes('D') && tScores['D'] >= 70) {
        recommendations.push('Depresyon belirtileri açısından detaylı değerlendirme önerilir.');
    }
    
    if (elevatedScales.includes('Pt') && tScores['Pt'] >= 70) {
        recommendations.push('Anksiyete bozuklukları açısından değerlendirme önerilir.');
    }
    
    if (elevatedScales.includes('Sc') && tScores['Sc'] >= 70) {
        recommendations.push('Psikotik belirtiler açısından acil değerlendirme gerekebilir.');
    }
    
    if (elevatedScales.includes('Pa') && tScores['Pa'] >= 70) {
        recommendations.push('Paranoid düşünceler açısından değerlendirme önerilir.');
    }
    
    if (recommendations.length === 0) {
        recommendations.push('Psikolojik destek ve takip önerilir.');
    }
    
    recommendations.push('Sonuçlar klinik görüşme ile desteklenmelidir.');
    
    return recommendations;
}

// Özet verilerini oluştur
async function generateSummaryData(tScores, gender) {
    try {
        // Geçerlilik ölçekleri için otomatik değerlendirme
        let validityEvaluation = '';
        
        // L, F, K ölçekleri için mmpi_interpretations tablosundan değerlendirme al
        const validityScales = ['L', 'F', 'K'];
        
        for (const scale of validityScales) {
            const score = tScores[scale] || 0;
            const interpretation = await getInterpretationFromDatabase(scale, score, gender);
            if (interpretation) {
                validityEvaluation += `${scale} Ölçeği (T=${score}): ${interpretation}\n\n`;
            } else {
                validityEvaluation += `${scale} Ölçeği (T=${score}): Bu aralığa ilişkin özgün bir durum tanımlanmamıştır.\n\n`;
            }
        }
        
        // Psikolog notları için varsayılan metin
        const psychologistNotes = 'Bu bölümde psikoloğun gözlemleri ve ek değerlendirmeleri yer alacaktır.';
        
        return {
            validity_scales_summary: validityEvaluation,
            psychologist_notes_summary: psychologistNotes
        };
    } catch (error) {
        console.error('Özet verileri oluşturulurken hata:', error);
        return {
            validity_scales_summary: 'Geçerlilik ölçekleri değerlendirmesi otomatik olarak oluşturulamadı.',
            psychologist_notes_summary: 'Bu bölümde psikoloğun gözlemleri ve ek değerlendirmeleri yer alacaktır.'
        };
    }
}

// Rapor sonucu verilerini oluştur
async function generateResultData(tScores, interpretations, gender) {
    try {
        // Klinik ölçekler için otomatik değerlendirme
        let clinicalEvaluation = '';
        
        // Klinik ölçeklerin değerlendirmesi
        const clinicalScales = ['Hs', 'D', 'Hy', 'Pd', 'Mf', 'Pa', 'Pt', 'Sc', 'Ma', 'Si'];
        
        for (const scale of clinicalScales) {
            const score = tScores[scale] || 0;
            const interpretation = await getInterpretationFromDatabase(scale, score, gender);
            if (interpretation) {
                clinicalEvaluation += `${scale} Ölçeği (T=${score}): ${interpretation}\n\n`;
            } else {
                clinicalEvaluation += `${scale} Ölçeği (T=${score}): Bu aralığa ilişkin özgün bir durum tanımlanmamıştır.\n\n`;
            }
        }
        
        // Genel değerlendirme
        const generalEvaluation = 'Bu bölümde genel psikolojik değerlendirme ve bulgular yer alacaktır.';
        
        // Sonuç ve öneriler
        const conclusionRecommendations = 'Bu bölümde sonuçlar ve öneriler yer alacaktır.';
        
        return {
            clinical_scales_result: clinicalEvaluation,
            general_evaluation: generalEvaluation,
            conclusion_recommendations: conclusionRecommendations
        };
    } catch (error) {
        console.error('Rapor sonucu verileri oluşturulurken hata:', error);
        return {
            clinical_scales_result: 'Klinik ölçekler değerlendirmesi otomatik olarak oluşturulamadı.',
            general_evaluation: 'Bu bölümde genel psikolojik değerlendirme ve bulgular yer alacaktır.',
            conclusion_recommendations: 'Bu bölümde sonuçlar ve öneriler yer alacaktır.'
        };
    }
}

// mmpi_interpretations tablosundan değerlendirme al
async function getInterpretationFromDatabase(scale, tScore, gender = null) {
    try {
        let query = PG_API
            .from('mmpi_interpretations')
            .select('description')
            .eq('scale_name', scale)
            .lte('min_t_score', tScore)
            .gte('max_t_score', tScore);
        
        // Mf ölçeği için cinsiyet filtresi ekle
        if (scale === 'Mf' && gender) {
            query = query.eq('gender', gender);
        }
        
        const { data } = await query.maybeSingle();
        
        if (!data) {
            return null;
        }
        
        return data.description;
    } catch (error) {
        console.error('Veritabanından değerlendirme alınırken hata:', error);
        return null;
    }
}

async function generateReport(testId) {
    // Parametre yoksa, detay modalında en son görüntülenen testi kullan
    if (!testId) testId = lastViewedTestId;

    debugLog('generateReport() BAŞLADI', { testId, lastViewedTestId });

    const test = allTestResults.find(t => t.id == testId);
    debugLog('1. allTestResults içinde test arandı', { bulunanTest: test || 'BULUNAMADI', toplamKayıt: allTestResults.length });

    if (!test) {
        debugLog('HATA: Test allTestResults dizisinde yok');
        showNotification('Test bulunamadı.', 'error');
        return;
    }

    debugLog('2. Test durumu kontrolü', { status: test.status, beklenen: 'completed' });
    if (test.status !== 'completed') {
        debugLog('UYARI: Test tamamlanmamış, rapor oluşturulamaz');
        showNotification('Sadece tamamlanmış testler için rapor oluşturulabilir.', 'warning');
        return;
    }

    try {
        // Önce bu test için rapor var mı kontrol et
        debugLog('3. Mevcut rapor sorgusu başlıyor', { test_result_id: testId });
        const { data: existingReport, error: checkError } = await PG_API
            .from('reports')
            .select('id')
            .eq('test_result_id', testId)
            .maybeSingle();

        debugLog('3. Mevcut rapor sorgusu tamamlandı', { existingReport, checkError });

        if (checkError) {
            debugLog('HATA: Mevcut rapor kontrolünde PostgREST hatası', checkError);
        }

        if (existingReport) {
            debugLog('Mevcut rapor bulundu, yönlendiriliyor', { raporId: existingReport.id });
            showNotification('Bu test için rapor zaten mevcut. Rapor görüntüleniyor...', 'info');
            window.open(`../report.html?id=${existingReport.id}`, '_blank');
            return;
        }

        showNotification('Rapor oluşturuluyor...', 'info');

        // Test cevaplarını al (test_results tablosundan)
        debugLog('4. test_results sorgusu başlıyor', { testId });
        const { data: testResult, error: answersError } = await PG_API
            .from('test_results')
            .select('test_answers, participant_id')
            .eq('id', testId)
            .single();

        debugLog('4. test_results sorgusu tamamlandı', {
            answersError,
            participant_id: testResult?.participant_id,
            test_answers_tip: typeof testResult?.test_answers,
            cevapSayisi: testResult?.test_answers ? Object.keys(testResult.test_answers).length : 0
        });

        if (answersError || !testResult) {
            debugLog('HATA: test_results sorgusu başarısız', { answersError, testResult });
            console.error('Test sonucu alınırken hata:', answersError);
            showNotification('Test sonucu alınırken hata oluştu.', 'error');
            return;
        }

        // JSONB formatındaki test_answers'ı dönüştür
        const testAnswers = Object.entries(testResult.test_answers || {}).map(([questionNumber, answer]) => ({
            question_number: questionNumber,
            answer: answer
        }));
        debugLog('5. test_answers dönüştürüldü', {
            toplamCevap: testAnswers.length,
            ilk5Cevap: testAnswers.slice(0, 5)
        });

        // Cinsiyet bilgisini participants tablosundan al
        debugLog('6. participants sorgusu başlıyor', { participant_id: testResult.participant_id });
        let gender = null;
        try {
            const { data: p } = await PG_API
                .from('participants')
                .select('gender')
                .eq('id', testResult.participant_id)
                .single();
            gender = p?.gender || null;
            debugLog('6. participants sorgusu tamamlandı', { gender, ham: p });
        } catch (genderErr) {
            debugLog('UYARI: participants sorgusu başarısız (gender null kullanılacak)', genderErr);
        }

        // Scoring keys'leri al
        debugLog('7. scoring_keys sorgusu başlıyor');
        const { data: scoringKeys, error: keysError } = await PG_API
            .from('scoring_keys')
            .select('scale_name, question_number, scoring_answer');

        debugLog('7. scoring_keys sorgusu tamamlandı', {
            keysError,
            anahtarSayisi: scoringKeys?.length ?? 0
        });

        if (keysError) {
            debugLog('HATA: scoring_keys sorgusu başarısız', keysError);
            console.error('Puanlama anahtarları alınırken hata:', keysError);
            showNotification('Puanlama anahtarları alınırken hata oluştu.', 'error');
            return;
        }

        if (!scoringKeys || scoringKeys.length === 0) {
            debugLog('HATA: scoring_keys tablosu boş veya erişilemiyor');
            console.error('Puanlama anahtarları tablosu boş.');
            showNotification('Veritabanında puanlama anahtarları bulunamadı. Lütfen sistem yöneticinize başvurun.', 'error');
            return;
        }

        // MMPI puanlarını hesapla
        debugLog('8. calculateMMPIScores() çağrılıyor', { gender, testAnswersSayisi: testAnswers.length, scoringKeysSayisi: scoringKeys.length });
        const scores = await calculateMMPIScores(testAnswers, scoringKeys, gender);
        debugLog('8. calculateMMPIScores() tamamlandı', {
            tScoreAnahtarlari: Object.keys(scores.tScores || {}),
            rawScores: scores.rawScores,
            validityAssessment: scores.validityAssessment
        });

        if (Object.keys(scores.tScores).length === 0) {
            debugLog('HATA: T-skor hesaplanamadı', { rawScores: scores.rawScores });
            console.error('T-skor hesaplanamadı. Raw skorlar:', scores.rawScores);
            showNotification('Skor hesaplamada bir hata oluştu. Lütfen daha sonra tekrar deneyin.', 'error');
            return;
        }

        // Özet ve rapor hesaplamalarını yap
        debugLog('9. generateSummaryData() ve generateResultData() çağrılıyor', { gender });
        const summaryData = await generateSummaryData(scores.tScores, gender);
        const resultData = await generateResultData(scores.tScores, scores.interpretations, gender);
        debugLog('9. Özet veriler hazırlandı', { summaryData, resultData });

        // Raporu veritabanına kaydet (mevcut reports tablosunu kullan)
        const reportContent = {
            raw_scores: scores.rawScores,
            t_scores: scores.tScores,
            interpretations: scores.interpretations,
            validity_assessment: scores.validityAssessment,
            summary: scores.summary,
            recommendations: scores.recommendations,
            summary_data: summaryData,
            result_data: resultData,
            generated_at: new Date().toISOString()
        };
        debugLog('10. reports tablosuna INSERT başlıyor', { test_result_id: testId, report_type: 'mmpi_standard' });

        const { data: reportData, error: reportError } = await PG_API
            .from('reports')
            .insert({
                test_result_id: testId,
                report_content: reportContent,
                report_type: 'mmpi_standard',
                generated_by: 'system'
            })
            .select()
            .single();

        debugLog('10. reports INSERT tamamlandı', { reportData, reportError });

        if (reportError) {
            debugLog('HATA: reports INSERT başarısız', reportError);
            console.error('Rapor kaydedilirken hata:', reportError);
            showNotification('Rapor kaydedilirken hata oluştu.', 'error');
            return;
        }

        debugLog('generateReport() BAŞARIYLA TAMAMLANDI', { raporId: reportData.id });
        showNotification('Rapor başarıyla oluşturuldu.', 'success');

        // Rapor sayfasını aç
        window.open(`../report.html?id=${reportData.id}`, '_blank');

    } catch (error) {
        debugLog('HATA: generateReport() beklenmeyen hata (catch bloğu)', { message: error.message, stack: error.stack });
        console.error('Rapor oluşturulurken hata:', error);
        showNotification('Rapor oluşturulurken beklenmeyen bir hata oluştu.', 'error');
    }
}

// Sonucu indir
function downloadResult(testId) {
    const test = allTestResults.find(t => t.id == testId);
    
    if (!test) {
        showNotification('Test bulunamadı.', 'error');
        return;
    }
    
    // JSON formatında test verisini indir
    const dataStr = JSON.stringify(test, null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    
    const link = document.createElement('a');
    link.href = url;
    link.download = `test_${testId}_${formatDateForFilename(new Date())}.json`;
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    
    URL.revokeObjectURL(url);
    
    showNotification('Test verisi indirildi.', 'success');
}

// Sonucu sil
function deleteResult(testId) {
    if (!confirm('Bu test sonucunu silmek istediğinizden emin misiniz?')) {
        return;
    }
    
    // Demo silme işlemi
    const index = allTestResults.findIndex(t => t.id == testId);
    if (index !== -1) {
        allTestResults.splice(index, 1);
        updateTable(allTestResults);
        updateResultsCount(allTestResults.length);
        showNotification('Test sonucu silindi.', 'success');
    } else {
        showNotification('Test bulunamadı.', 'error');
    }
}

// Yardımcı fonksiyonlar
function getStatusText(status) {
    switch (status) {
        case 'completed': return 'Tamamlandı';
        case 'in_progress': return 'Devam Ediyor';
        case 'pending': return 'Bekliyor';
        default: return 'Bilinmiyor';
    }
}

function getScoreColor(score) {
    if (score >= 80) return '#28a745';
    if (score >= 60) return '#ffc107';
    return '#dc3545';
}

function formatDate(dateString) {
    const date = new Date(dateString);
    return date.toLocaleDateString('tr-TR') + ' ' + date.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
}

function formatDateForInput(date) {
    return date.toISOString().split('T')[0];
}

async function deleteReport(reportId, testId, closeModal) {
    if (!confirm('Bu raporu silmek istediğinizden emin misiniz?')) return;

    try {
        const { error } = await PG_API
            .from('reports')
            .eq('id', reportId)
            .delete();

        if (error) throw error;

        showNotification('Rapor başarıyla silindi.', 'success');

        if (closeModal) {
            const modalEl = document.getElementById('testDetailModal');
            const modal = bootstrap.Modal.getInstance(modalEl);
            if (modal) modal.hide();
        }

        // Tabloyu yenile
        if (typeof updateTable === 'function') {
            updateTable(allTestResults);
        }

        // DataTable'ı yeniden çiz
        if (typeof dataTable !== 'undefined' && dataTable) {
            dataTable.draw(false);
        }
    } catch (error) {
        console.error('Rapor silinirken hata:', error);
        showNotification('Rapor silinirken hata oluştu.', 'error');
    }
}

function formatDateForFilename(date) {
    return date.toISOString().split('T')[0].replace(/-/g, '');
}

function showLoading(show) {
    // Loading indicator göster/gizle
    if (show) {
        document.body.style.cursor = 'wait';
    } else {
        document.body.style.cursor = 'default';
    }
}

function showNotification(message, type = 'info') {
    // Toast notification oluştur
    const toast = document.createElement('div');
    toast.className = `toast align-items-center text-white bg-${type === 'error' ? 'danger' : type} border-0`;
    toast.setAttribute('role', 'alert');
    toast.innerHTML = `
        <div class="d-flex">
            <div class="toast-body">
                <i class="fas fa-${type === 'error' ? 'exclamation-triangle' : 'info-circle'} me-2"></i>
                ${escapeHtml(message)}
            </div>
            <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button>
        </div>
    `;
    
    // Toast container oluştur (yoksa)
    let toastContainer = document.querySelector('.toast-container');
    if (!toastContainer) {
        toastContainer = document.createElement('div');
        toastContainer.className = 'toast-container position-fixed top-0 end-0 p-3';
        toastContainer.style.zIndex = '9999';
        document.body.appendChild(toastContainer);
    }
    
    toastContainer.appendChild(toast);
    
    // Toast'ı göster
    const bsToast = new bootstrap.Toast(toast);
    bsToast.show();
    
    // Toast kapandığında DOM'dan kaldır
    toast.addEventListener('hidden.bs.toast', function() {
        toast.remove();
    });
}

// Güvenli HTML için escape fonksiyonu
function escapeHtml(str) {
    if (!str) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// --- TEST CEVAPLARI MODALI İŞLEMLERİ ---

let cachedQuestions = null;

async function fetchAllQuestions() {
    if (cachedQuestions) return cachedQuestions;
    try {
        const { data, error } = await PG_API
            .from('questions')
            .select('id, question_number, question_text')
            .order('question_number', { ascending: true });
        
        if (error) {
            console.error('Sorular yüklenirken hata:', error);
            return [];
        }
        cachedQuestions = data || [];
        return cachedQuestions;
    } catch (err) {
        console.error('Questions fetch exception:', err);
        return [];
    }
}

async function openAnswersModal(test) {
    const fullName = test.participantName || 'İsimsiz Katılımcı';
    
    document.getElementById('answersModalTitle').innerHTML = `
        <i class="fas fa-tasks me-2"></i>Test Cevapları: <span class="text-warning">${escapeHtml(fullName)}</span>
    `;

    document.getElementById('answersLoadingSpinner').style.display = 'block';
    document.getElementById('answersGridList').style.display = 'none';

    const answersModal = new bootstrap.Modal(document.getElementById('answersViewModal'));
    answersModal.show();

    // Reset filters & search
    document.getElementById('answersSearchInput').value = '';
    document.getElementById('answersFilterSelect').value = 'all';

    const questions = await fetchAllQuestions();
    renderAnswersGrid(questions, test.testAnswers || {});
    setupAnswersFilterEvents(questions, test.testAnswers || {});
}

function renderAnswersGrid(questions, userAnswers) {
    const spinner = document.getElementById('answersLoadingSpinner');
    const gridList = document.getElementById('answersGridList');
    
    spinner.style.display = 'none';
    gridList.style.display = 'flex';

    let trueCount = 0, falseCount = 0, dontKnowCount = 0, unansweredCount = 0;

    // Filter values
    const searchVal = (document.getElementById('answersSearchInput').value || '').toLowerCase().trim();
    const filterVal = document.getElementById('answersFilterSelect').value;

    gridList.innerHTML = '';
    let visibleCount = 0;

    questions.forEach(q => {
        const qNum = q.question_number;
        const qText = q.question_text || '';
        const answer = userAnswers[qNum] || userAnswers[String(qNum)];

        if (answer === 'Doğru') trueCount++;
        else if (answer === 'Yanlış') falseCount++;
        else if (answer === 'Bilmiyorum') dontKnowCount++;
        else unansweredCount++;

        // Apply filters
        let matchesSearch = !searchVal || String(qNum).includes(searchVal) || qText.toLowerCase().includes(searchVal);
        let matchesFilter = true;

        if (filterVal === 'Doğru' || filterVal === 'Yanlış' || filterVal === 'Bilmiyorum') {
            matchesFilter = (answer === filterVal);
        } else if (filterVal === 'unanswered') {
            matchesFilter = !answer;
        } else if (filterVal === 'answered') {
            matchesFilter = !!answer;
        }

        if (matchesSearch && matchesFilter) {
            visibleCount++;
            let badgeClass = 'bg-secondary bg-opacity-20 text-dark border-secondary';
            let badgeIcon = 'fa-minus';
            let answerText = 'Cevaplanmadı';

            if (answer === 'Doğru') {
                badgeClass = 'bg-success bg-opacity-10 text-success border-success';
                badgeIcon = 'fa-check';
                answerText = 'Doğru';
            } else if (answer === 'Yanlış') {
                badgeClass = 'bg-danger bg-opacity-10 text-danger border-danger';
                badgeIcon = 'fa-times';
                answerText = 'Yanlış';
            } else if (answer === 'Bilmiyorum') {
                badgeClass = 'bg-warning bg-opacity-20 text-dark border-warning';
                badgeIcon = 'fa-question';
                answerText = 'Bilmiyorum';
            }

            const colDiv = document.createElement('div');
            colDiv.className = 'col';
            colDiv.innerHTML = `
                <div class="card h-100 border-0 shadow-sm p-3 position-relative" style="border-left: 4px solid ${answer === 'Doğru' ? '#198754' : answer === 'Yanlış' ? '#dc3545' : answer === 'Bilmiyorum' ? '#ffc107' : '#6c757d'} !important;">
                    <div class="d-flex justify-content-between align-items-start mb-2">
                        <span class="badge bg-dark text-white fw-bold">Soru #${qNum}</span>
                        <span class="badge border px-2 py-1 ${badgeClass} fw-bold">
                            <i class="fas ${badgeIcon} me-1"></i>${answerText}
                        </span>
                    </div>
                    <p class="card-text text-dark mb-0 fs-6 fw-normal">${escapeHtml(qText)}</p>
                </div>
            `;
            gridList.appendChild(colDiv);
        }
    });

    // Update statistics header
    document.getElementById('ansStatTrue').textContent = trueCount;
    document.getElementById('ansStatFalse').textContent = falseCount;
    document.getElementById('ansStatDontKnow').textContent = dontKnowCount;
    document.getElementById('ansStatUnanswered').textContent = unansweredCount;
    document.getElementById('visibleAnswersCount').textContent = `${visibleCount} / ${questions.length} Soru Gösteriliyor`;

    if (visibleCount === 0) {
        gridList.innerHTML = `
            <div class="col-12 text-center py-5 text-muted">
                <i class="fas fa-search fa-3x mb-3 text-secondary opacity-50"></i>
                <p class="fs-5">Kriterlere uygun soru bulunamadı.</p>
            </div>
        `;
    }
}

function setupAnswersFilterEvents(questions, userAnswers) {
    const searchInput = document.getElementById('answersSearchInput');
    const filterSelect = document.getElementById('answersFilterSelect');

    const updateView = () => renderAnswersGrid(questions, userAnswers);

    searchInput.removeEventListener('input', updateView);
    filterSelect.removeEventListener('change', updateView);

    searchInput.addEventListener('input', updateView);
    filterSelect.addEventListener('change', updateView);
}
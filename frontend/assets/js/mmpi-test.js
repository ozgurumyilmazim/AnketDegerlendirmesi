// MMPI Test Logic
// Test yönetimi ve soru navigasyonu

class MMPITest {
    constructor() {
        this.currentQuestionIndex = 0;
        this.answers = {};
        this.dontKnowCount = 0;
        this.maxDontKnow = testConfig?.maxDontKnowAnswers || 10;
        this.startTime = null;
        this.endTime = null;
        this.questions = [];
        this.isLoading = true;
        this.sessionCode = null;
        this.autoSaveTimer = null;
        // Kaydet ve Çık / test tamamlandıktan sonra ilerlemeyi tekrar
        // yazmayı engeller (örn. sekme değişiminde tetiklenen kayıt).
        this.isSessionSaved = false;

        // DOM elementleri (jQuery ile)
        this.$questionText = $('#questionText');
        this.$questionContainer = $('#questionContainer');
        this.$answerOptions = $('#answerOptions');
        this.$progressBar = $('#progressBar');
        this.$progressText = $('#progressText');
        this.$dontKnowCounter = $('#dontKnowCounter');
        this.$dontKnowCountElement = $('#dontKnowCount');
        this.$prevBtn = $('#prevBtn');
        this.$nextBtn = $('#nextBtn');
        this.$finishBtn = $('#finishBtn');
        this.$saveExitBtn = $('#saveExitBtn');
        this.$answerFeedbackOverlay = $('#answerFeedbackOverlay');
        this.$feedbackIcon = $('#feedbackIcon');
        this.$directionHintOverlay = $('#directionHintOverlay');
        this.isAdvancing = false;
        this.hintTimer = null;

        // Test başlat
        this.initializeTest();
        this.bindEvents();
    }

    // Soruları yükle
    async loadQuestions() {
        try {
            console.log('loadQuestions başladı');
            console.log('PG_API object:', typeof PG_API, PG_API);

            // PG_API kontrolü
            if (typeof PG_API === 'undefined' || !PG_API) {
                throw new Error('PG_API client bulunamadı. Lütfen sayfayı yenileyin.');
            }

            console.log('PG_API bağlantısı deneniyor...');

            // PG_API'den veri çek
            const { data, error } = await PG_API
                .from('questions')
                .select('id, question_number, question_text, category_id')
                .order('question_number', { ascending: true });

            console.log('PG_API yanıtı:', { data, error });

            if (error) {
                console.error('PG_API sorgu hatası:', error);
                throw new Error(`Veritabanı hatası: ${error.message}`);
            }

            if (!data || data.length === 0) {
                throw new Error('Veritabanında hiç soru bulunamadı.');
            }

            this.questions = data;
            console.log(`${data.length} soru başarıyla yüklendi.`);
            console.log('İlk soru:', data[0]);

        } catch (error) {
            console.error('Sorular yüklenirken hata:', error);
            throw error;
        }
    }

    // Loading göster
    showLoading(message = 'Yükleniyor...') {
        if (!this.$questionContainer.length) return;

        const $loadingDiv = $('<div>', {
            id: 'questionLoading',
            class: 'text-center p-4',
            html: `
                <div class="spinner-border text-primary" role="status">
                    <span class="visually-hidden">Loading...</span>
                </div>
                <div class="mt-2">${typeof window.escapeHtml === 'function' ? window.escapeHtml(message) : ''}</div>
            `
        });

        this.$questionContainer.append($loadingDiv);

        // Butonları devre dışı bırak
        this.$prevBtn.prop('disabled', true);
        this.$nextBtn.prop('disabled', true);
        this.$finishBtn.prop('disabled', true);
    }

    // Loading gizle
    hideLoading() {
        this.isLoading = false;
        $('#questionLoading').remove();
    }

    // Loading hatası
    handleLoadingError(error) {
        this.hideLoading();

        if (!this.questionContainer) return;

        const errorDiv = document.createElement('div');
        errorDiv.className = 'alert alert-danger text-center';
        const safeMessage = typeof window.escapeHtml === 'function'
            ? window.escapeHtml(error && error.message ? error.message : String(error || ''))
            : '';
        errorDiv.innerHTML = `
            <h5>Sorular Yüklenemedi</h5>
            <p>Test soruları yüklenirken bir hata oluştu:</p>
            <p><small>${safeMessage}</small></p>
            <button class="btn btn-primary" onclick="location.reload()">Tekrar Dene</button>
            <button class="btn btn-secondary ms-2" onclick="window.history.back()">Geri Dön</button>
        `;

        this.questionContainer.appendChild(errorDiv);
    }

    // Kişinin daha önce test yapıp yapmadığını sunucudan kontrol et
    async checkPreviousTest() {
        try {
            const participantInfo = JSON.parse(localStorage.getItem('mmpiPersonalInfo') || '{}');
            if (!participantInfo.tcNo || typeof PG_API === 'undefined' || !PG_API) {
                return false;
            }

            const { data, error } = await PG_API.rpc('participant_precheck', { p_tc_no: participantInfo.tcNo });
            if (error) {
                console.error('Önceki test kontrolü başarısız:', error);
                return false;
            }
            if (data && data.completed) {
                this.showPreviousTestWarning();
                return true;
            }
            return false;
        } catch (error) {
            console.error('Önceki test kontrolü hatası:', error);
            return false;
        }
    }

    // Daha önce test yapıldığına dair uyarı göster
    showPreviousTestWarning() {
        this.hideLoading();

        // Test container'ını gizle
        const testContainer = document.querySelector('.test-container');
        if (testContainer) {
            testContainer.style.display = 'none';
        }

        // Uyarı mesajı için container oluştur
        const warningContainer = document.createElement('div');
        warningContainer.className = 'container-fluid d-flex align-items-start justify-content-center';
        warningContainer.style.paddingTop = '50px';
        warningContainer.style.minHeight = '100vh';
        warningContainer.innerHTML = `
            <div class="container">
                <div class="card fade-in">
                    <div class="text-center">
                        <div class="mb-4">
                            <i class="fas fa-exclamation-triangle text-warning" style="font-size: 4rem;"></i>
                        </div>
                            <h3 class="text-warning mb-4">Test Daha Önce Tamamlanmış</h3>
                        <div class="alert alert-warning">
                            <p class="mb-2"><strong>Bu kişisel bilgilerle daha önce test yapılmış.</strong></p>
                            <p class="mb-0">Aynı kişi için tekrar test yapılamaz.</p>
                        </div>
                        <div class="mt-4">
                            <button class="btn btn-primary btn-lg" onclick="window.location.href='index.html'">
                                <i class="fas fa-home"></i> Ana Sayfaya Dön
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        `;

        // Sayfaya ekle
        document.body.appendChild(warningContainer);

        // Butonları devre dışı bırak
        if (this.$prevBtn) this.$prevBtn.prop('disabled', true);
        if (this.$nextBtn) this.$nextBtn.prop('disabled', true);
        if (this.$finishBtn) this.$finishBtn.prop('disabled', true);
    }

    async initializeTest() {
        console.log('initializeTest başladı');

        // Katılımcı bilgisi ve sunucu tokenı yoksa teste başlanamaz.
        const personalInfo = localStorage.getItem('mmpiPersonalInfo');
        const participantToken = localStorage.getItem('mmpiParticipantToken');
        if (!personalInfo || !participantToken) {
            window.location.href = 'personal-info.html';
            return;
        }

        // Kaydedilmiş oturumdan devam etme kontrolü
        const isResume = this.loadSavedSession();
        if (!isResume) {
            window.location.href = 'personal-info.html';
            return;
        }

        // Önce kişinin daha önce testi tamamlayıp tamamlamadığını kontrol et
        const hasCompletedTest = await this.checkPreviousTest();
        if (hasCompletedTest) {
            return; // Test durduruldu
        }

        // Test başlangıç zamanını kaydet
        if (!this.startTime) {
            this.startTime = new Date().toISOString();
            localStorage.setItem('mmpiTestStartTime', this.startTime);
        }

        // Bilmiyorum sayacını başlangıçta güncelle
        this.updateDontKnowCounter();

        // Loading göster
        this.showLoading('Sorular yükleniyor...');
        console.log('Loading gösterildi');

        try {
            // Soruları yükle
            await this.loadQuestions();
            console.log('Sorular yüklendi:', this.questions.length);

            if (this.questions.length === 0) {
                throw new Error('Hiçbir soru yüklenemedi.');
            }

            // Loading gizle
            this.hideLoading();

            // İlk soruyu göster (veya kaldığı yerden devam et)
            this.isLoading = false;
            this.displayQuestion();
            this.updateProgress();
            this.updateDontKnowCounter();

            // Otomatik kaydetme zamanlayıcısını başlat
            this.startAutoSave();

            console.log('Test başarıyla başlatıldı');
        } catch (error) {
            console.error('Sorular yüklenirken hata oluştu:', error);
            this.handleLoadingError(error);
        }

    }

    // Cevap görsel geri bildirimi (flash)
    showAnswerFeedback(value) {
        if (!this.$answerFeedbackOverlay.length) {
            this.$answerFeedbackOverlay = $('#answerFeedbackOverlay');
            this.$feedbackIcon = $('#feedbackIcon');
        }
        if (!this.$answerFeedbackOverlay.length) return;

        this.$answerFeedbackOverlay.removeClass('feedback-true feedback-false feedback-dontknow show');

        if (value === 'true') {
            this.$answerFeedbackOverlay.addClass('feedback-true show');
            this.$feedbackIcon.html('<i class="fas fa-check"></i> Doğru');
        } else if (value === 'false') {
            this.$answerFeedbackOverlay.addClass('feedback-false show');
            this.$feedbackIcon.html('<i class="fas fa-times"></i> Yanlış');
        } else if (value === 'dont_know') {
            this.$answerFeedbackOverlay.addClass('feedback-dontknow show');
            this.$feedbackIcon.html('<i class="fas fa-question"></i> Bilmiyorum');
        }

        setTimeout(() => {
            this.$answerFeedbackOverlay.removeClass('show');
        }, 160);
    }

    // Yönlendirme ipucu göster (oturumda ilk kez açıldığında)
    showDirectionHint() {
        if (sessionStorage.getItem('mmpi_hint_dismissed') === 'true') {
            if (this.$directionHintOverlay.length) {
                this.$directionHintOverlay.addClass('hidden').hide();
            }
            return;
        }

        if (this.$directionHintOverlay.length) {
            this.$directionHintOverlay.removeClass('hidden').show();
            if (this.hintTimer) clearTimeout(this.hintTimer);
            this.hintTimer = setTimeout(() => {
                this.dismissDirectionHint();
            }, 4000);
        }
    }

    // Yönlendirme ipucunu kapat
    dismissDirectionHint() {
        if (this.hintTimer) {
            clearTimeout(this.hintTimer);
            this.hintTimer = null;
        }
        if (this.$directionHintOverlay.length) {
            this.$directionHintOverlay.addClass('hidden');
            setTimeout(() => {
                this.$directionHintOverlay.hide();
            }, 350);
        }
        sessionStorage.setItem('mmpi_hint_dismissed', 'true');
    }

    // Hızlı cevap verme (fare, kaydırma, klavye ve radio tıklamalarında çağrılır)
    submitAnswer(value) {
        if (this.isLoading || this.questions.length === 0 || this.isAdvancing) return;

        // Bilmiyorum sınırı kontrolü
        if (value === 'dont_know') {
            const currentQuestion = this.questions[this.currentQuestionIndex];
            const currentAnswer = this.answers[currentQuestion?.question_number];
            if (this.dontKnowCount >= this.maxDontKnow && currentAnswer !== 'Bilmiyorum') {
                this.showWarning(`En fazla ${this.maxDontKnow} adet "Bilmiyorum" cevabı verebilirsiniz.`);
                return;
            }
        }

        this.dismissDirectionHint();

        // Radio butonunu işaretle
        $(`input[name="answer"][value="${value}"]`).prop('checked', true);

        // Cevabı kaydet ve UI'ı güncelle
        this.handleAnswerChange();

        // Görsel geri bildirim göster (flash)
        this.showAnswerFeedback(value);

        // Son soru değilse 200 ms sonra otomatik bir sonraki soruya geç
        if (this.currentQuestionIndex < this.questions.length - 1) {
            this.isAdvancing = true;
            setTimeout(() => {
                this.nextQuestion();
                this.isAdvancing = false;
            }, 200);
        }
    }

    bindEvents() {
        console.log('bindEvents çağrıldı');

        // Cevap seçenekleri (Radio buton doğrudan tıklandığında)
        $('input[name="answer"]').on('change', () => {
            const selectedValue = $('input[name="answer"]:checked').val();
            if (selectedValue) {
                this.submitAnswer(selectedValue);
            }
        });

        // Navigasyon butonları
        this.$prevBtn.on('click', (e) => {
            e.stopPropagation();
            this.previousQuestion();
        });

        this.$nextBtn.on('click', (e) => {
            e.stopPropagation();
            this.nextQuestion();
        });

        this.$finishBtn.on('click', (e) => {
            e.stopPropagation();
            this.finishTest();
        });

        this.$saveExitBtn.on('click', (e) => {
            e.stopPropagation();
            this.saveAndExit();
        });

        // ── Klavye kısayolları ──
        document.addEventListener('keydown', (e) => {
            // Eğer bir modal veya input içindeyse klavye kısayollarını çalıştırma
            if ($(e.target).is('input, textarea, select')) return;

            if (e.key === 'ArrowLeft' && this.$prevBtn && !this.$prevBtn.prop('disabled')) {
                this.previousQuestion();
            } else if (e.key === 'ArrowRight' && this.$nextBtn && !this.$nextBtn.prop('disabled')) {
                this.nextQuestion();
            } else if (e.key === '1' || e.key === 'D' || e.key === 'd') {
                this.submitAnswer('true');
            } else if (e.key === '2' || e.key === 'Y' || e.key === 'y') {
                this.submitAnswer('false');
            } else if (e.key === '3' || e.key === 'B' || e.key === 'b') {
                this.submitAnswer('dont_know');
            }
        });

        // ── Masaüstü Fare Tıklama İşleyicisi (.question-container üzerinde) ──
        // Sol tık -> Doğru, Sağ tık -> Yanlış, Orta tık -> Bilmiyorum
        this.$questionContainer.on('mousedown', (e) => {
            // Eğer bir buton, link veya form elemanına tıklandıysa özel mousedown'u çalıştırma
            if ($(e.target).closest('button, a, input, select, .modal').length) return;

            if (this.isLoading || this.questions.length === 0) return;

            if (e.button === 0) {
                // Sol tık -> Doğru
                this.submitAnswer('true');
            } else if (e.button === 2) {
                // Sağ tık -> Yanlış
                e.preventDefault();
                this.submitAnswer('false');
            } else if (e.button === 1) {
                // Orta tık -> Bilmiyorum
                e.preventDefault();
                this.submitAnswer('dont_know');
            }
        });

        // Sağ tık bağlam menüsünü soru konteynerinde engelle
        this.$questionContainer.on('contextmenu', (e) => {
            e.preventDefault();
        });

        // ── Mobil Dokunmatik Kaydırma (Swipe) İşleyicisi ──
        // Sağa kaydır -> Doğru, Sola kaydır -> Yanlış, Aşağı kaydır -> Bilmiyorum
        let touchStartX = null;
        let touchStartY = null;

        this.$questionContainer.on('touchstart', (e) => {
            const touch = e.originalEvent.touches[0];
            touchStartX = touch.clientX;
            touchStartY = touch.clientY;
        });

        this.$questionContainer.on('touchend', (e) => {
            if (touchStartX === null || touchStartY === null) return;
            const touch = e.originalEvent.changedTouches[0];
            const deltaX = touch.clientX - touchStartX;
            const deltaY = touch.clientY - touchStartY;
            const absX = Math.abs(deltaX);
            const absY = Math.abs(deltaY);
            const threshold = 40; // Minimum kaydırma mesafesi piksel olarak

            if (absX > threshold && absX > absY) {
                // Yatay kaydırma
                if (deltaX > threshold) {
                    // Sağa kaydırma -> Doğru
                    this.submitAnswer('true');
                } else if (deltaX < -threshold) {
                    // Sola kaydırma -> Yanlış
                    this.submitAnswer('false');
                }
            } else if (deltaY > threshold && absY > absX) {
                // Dikey aşağı kaydırma -> Bilmiyorum
                this.submitAnswer('dont_know');
            }

            touchStartX = null;
            touchStartY = null;
        });
    }

    displayQuestion(slideDirection = 'right') {
        console.log('displayQuestion çağrıldı');
        console.log('isLoading:', this.isLoading);
        console.log('questions.length:', this.questions.length);

        if (this.isLoading || this.questions.length === 0) {
            console.log('Sorular yüklenemedi veya yükleniyor');
            return;
        }

        const question = this.questions[this.currentQuestionIndex];
        console.log('Gösterilecek soru:', question);

        if (!question) {
            console.error('Soru bulunamadı:', this.currentQuestionIndex);
            return;
        }

        // Soru metnini göster
        this.$questionText.text(`${question.question_number}. ${question.question_text}`);
        console.log('Soru metni ayarlandı:', this.$questionText.text());

        // Önceki cevabı yükle (question_number bazlı, değer: Doğru/Yanlış/Bilmiyorum)
        const previousAnswerDisplay = this.answers[question.question_number];
        const previousAnswerValue = this.mapDisplayToValue(previousAnswerDisplay);
        $('input[name="answer"]').each(function () {
            $(this).prop('checked', $(this).val() === previousAnswerValue);
        });

        // Bilmiyorum seçeneğini kontrol et
        this.updateDontKnowOption();

        // Buton durumlarını güncelle
        this.updateButtons();

        // Yönlendirme ipucunu göster (ilk soruda gösterilir)
        if (this.currentQuestionIndex === 0) {
            this.showDirectionHint();
        }

        // Animasyon ekle
        if (this.$questionContainer.length) {
            this.$questionContainer.removeClass('slide-in-right slide-in-left fade-in');
            const animClass = slideDirection === 'left' ? 'slide-in-left' : 'slide-in-right';
            setTimeout(() => {
                this.$questionContainer.addClass(animClass);
            }, 10);
        } else {
            console.error('questionContainer elementi bulunamadı');
        }
    }

    handleAnswerChange() {
        const selectedAnswer = $('input[name="answer"]:checked');
        if (selectedAnswer.length === 0) return;

        const currentQuestion = this.questions[this.currentQuestionIndex];
        const questionKey = currentQuestion.question_number; // Her zaman question_number kullan
        const selectedValue = selectedAnswer.val(); // 'true' | 'false' | 'dont_know'
        const newAnswerDisplay = this.mapValueToDisplay(selectedValue); // 'Doğru' | 'Yanlış' | 'Bilmiyorum'
        const oldAnswerDisplay = this.answers[questionKey];

        // Bilmiyorum sayısını güncelle
        if (oldAnswerDisplay === 'Bilmiyorum' && newAnswerDisplay !== 'Bilmiyorum') {
            this.dontKnowCount--;
        } else if (oldAnswerDisplay !== 'Bilmiyorum' && newAnswerDisplay === 'Bilmiyorum') {
            this.dontKnowCount++;
        }

        // Cevabı kaydet
        this.answers[questionKey] = newAnswerDisplay;

        // UI'ı güncelle
        this.updateDontKnowCounter();
        this.updateDontKnowOption();
        this.updateButtons();
        this.hideWarning();

        // Cevapları localStorage'a kaydet
        this.saveProgress();
    }

    updateDontKnowOption() {
        const $dontKnowRadio = $('#answerDontKnow');
        const $dontKnowLabel = $('label[for="answerDontKnow"]');

        if ($dontKnowRadio.length && $dontKnowLabel.length) {
            if (this.dontKnowCount >= this.maxDontKnow && !$dontKnowRadio.prop('checked')) {
                $dontKnowRadio.prop('disabled', true);
                $dontKnowLabel.css('opacity', '0.5');
                $dontKnowLabel.css('cursor', 'not-allowed');
            } else {
                $dontKnowRadio.prop('disabled', false);
                $dontKnowLabel.css('opacity', '1');
                $dontKnowLabel.css('cursor', 'pointer');
            }
        }
    }

    updateDontKnowCounter() {
        const remaining = this.maxDontKnow - this.dontKnowCount;
        if (this.$dontKnowCountElement) {
            this.$dontKnowCountElement.text(remaining);
        }

        if (this.$dontKnowCounter) {
            if (remaining <= 2) {
                this.$dontKnowCounter.removeClass().addClass('alert alert-warning');
            } else if (remaining === 0) {
                this.$dontKnowCounter.removeClass().addClass('alert alert-danger');
            } else {
                this.$dontKnowCounter.removeClass().addClass('alert alert-info');
            }
        }
    }

    updateProgress() {
        if (this.questions.length === 0) return;

        const progress = ((this.currentQuestionIndex + 1) / this.questions.length) * 100;

        if (this.$progressBar) {
            this.$progressBar.css('width', progress + '%');
        }
        if (this.$progressText) {
            this.$progressText.text(`${this.currentQuestionIndex + 1} / ${this.questions.length}`);
            // İlerleme çubuğunun genişliğini ayarla
            this.$progressBar.css('minWidth', '120px');
        }
    }

    updateButtons() {
        // Önceki buton
        this.$prevBtn.prop('disabled', this.currentQuestionIndex === 0);

        // Sonraki/Bitir buton
        const hasAnswer = $('input[name="answer"]:checked').length > 0;

        if (this.currentQuestionIndex === this.questions.length - 1) {
            // Son soru
            this.$nextBtn.hide();
            this.$finishBtn.show();
            this.$finishBtn.prop('disabled', !hasAnswer);
        } else {
            // Diğer sorular
            this.$nextBtn.show();
            this.$nextBtn.prop('disabled', !hasAnswer);
            this.$finishBtn.hide();
        }
    }

    previousQuestion() {
        if (this.currentQuestionIndex > 0) {
            this.currentQuestionIndex--;
            this.displayQuestion('left');
            this.updateProgress();
        }
    }

    nextQuestion() {
        const hasAnswer = $('input[name="answer"]:checked').length > 0;
        if (!hasAnswer) {
            this.showWarning('Lütfen bir cevap seçin.');
            return;
        }

        if (this.currentQuestionIndex < this.questions.length - 1) {
            this.currentQuestionIndex++;
            this.displayQuestion('right');
            this.updateProgress();
        }
    }

    finishTest() {
        const hasAnswer = $('input[name="answer"]:checked').length > 0;
        if (!hasAnswer) {
            this.showWarning('Lütfen son soruyu da cevaplayın.');
            return;
        }

        // Tüm soruların cevaplanıp cevaplanmadığını kontrol et
        const unansweredQuestions = [];
        this.questions.forEach(question => {
            const questionKey = question.question_number;
            if (this.answers[questionKey] === undefined) {
                unansweredQuestions.push(questionKey);
            }
        });

        if (unansweredQuestions.length > 0) {
            const confirmFinish = confirm(
                `${unansweredQuestions.length} soru cevaplanmamış. ` +
                'Testi yine de tamamlamak istiyor musunuz?'
            );
            if (!confirmFinish) {
                return;
            }
        }

        // Test bitiş zamanını kaydet
        this.endTime = new Date().toISOString();
        localStorage.setItem('mmpiTestEndTime', this.endTime);

        // Test tamamlandı; görünürlük değişiminde ilerlemeyi tekrar yazma.
        this.isSessionSaved = true;

        // beforeunload event listener'ını kaldır
        this.removeBeforeUnloadListener();

        // Oturum bilgilerini temizle (test tamamlandı)
        localStorage.removeItem('mmpiSessionCode');
        localStorage.removeItem('mmpiTestProgress');

        // Loading modal göster
        const $loadingModal = $('#loadingModal');
        if ($loadingModal.length && typeof bootstrap !== 'undefined') {
            const modal = new bootstrap.Modal($loadingModal[0]);
            modal.show();
        }

        // Test sonuçlarını kaydet
        this.saveTestResults().then(() => {
            // Tamamlama sayfasına yönlendir
            setTimeout(() => {
                window.location.href = 'test-complete.html';
            }, 2000);
        }).catch(error => {
            console.error('Test sonuçları kaydedilemedi:', error);
            if ($loadingModal.length && typeof bootstrap !== 'undefined') {
                const modal = bootstrap.Modal.getInstance($loadingModal[0]);
                if (modal) modal.hide();
            }
            this.showWarning('Test sonuçları kaydedilirken bir hata oluştu. Lütfen tekrar deneyin.');
        });
    }

    loadSavedSession() {
        const savedProgress = localStorage.getItem('mmpiTestProgress');
        const sessionCode = localStorage.getItem('mmpiSessionCode');
        const participantToken = localStorage.getItem('mmpiParticipantToken');

        if (!savedProgress || !sessionCode || !participantToken) {
            return false;
        }

        try {
            const progress = JSON.parse(savedProgress);

            // Kaydedilmiş ilerleme şu anki katılımcıya ait değilse yükleme.
            // Bu, aynı tarayıcıda farklı bir kişiyle yeni test başlatıldığında
            // önceki cevapların yeni teste taşınmasını engeller.
            if (typeof MMPIStorage !== 'undefined' &&
                !MMPIStorage.progressBelongsToCurrentParticipant(progress)) {
                console.warn('Kaydedilmiş oturum farklı bir katılımcıya ait, temizleniyor.');
                MMPIStorage.clearSurveySession();
                return false;
            }

            this.currentQuestionIndex = progress.currentQuestionIndex || 0;
            this.answers = progress.answers || {};
            this.dontKnowCount = progress.dontKnowCount || 0;
            this.startTime = progress.startTime || new Date().toISOString();
            this.sessionCode = sessionCode;
            console.log('Kaydedilmiş oturum yüklendi:', sessionCode);
            return true;
        } catch (e) {
            console.error('Kaydedilmiş oturum yüklenirken hata:', e);
        }

        return false;
    }

    async saveToDb(isComplete = false) {
        if (typeof PG_API === 'undefined' || !PG_API) {
            throw new Error('Veritabanı bağlantısı bulunamadı.');
        }
        const token = localStorage.getItem('mmpiParticipantToken');
        if (!token) {
            throw new Error('Katılımcı oturumu bulunamadı. Lütfen kişisel bilgilerinizi tekrar girin.');
        }
        if (!this.sessionCode) {
            throw new Error('Oturum kodu bulunamadı.');
        }

        const data = {
            test_answers: this.answers || {},
            start_time: this.startTime,
            dont_know_count: this.dontKnowCount,
            completed_questions: Object.keys(this.answers || {}).length,
            total_questions: this.questions.length || 567,
            status: isComplete ? 'completed' : 'in_progress',
            current_index: this.currentQuestionIndex
        };
        if (isComplete) {
            data.end_time = this.endTime || new Date().toISOString();
        }

        const { data: result, error } = await PG_API.rpc('participant_save', {
            p_token: token,
            p_data: data
        });
        if (error) throw error;
        console.log('Test kaydı sunucuya kaydedildi:', result);
        return result;
    }

    async saveAndExit() {
        if (this.isLoading) return;

        // Son cevabı kaydet
        this.handleAnswerChange();

        if (!this.sessionCode) {
            this.showWarning('Oturum kodu bulunamadı. Lütfen sayfayı yenileyin.');
            return;
        }

        // İlerlemeyi localStorage'a kaydet (sunucu oturum kodunu değiştirme)
        this.saveProgress();

        // Veritabanına kaydet
        try {
            await this.saveToDb(false);
        } catch (error) {
            console.error('Test kaydedilemedi:', error);
            this.showWarning('Test kaydedilemedi: ' + (error?.message || error));
            return;
        }

        // Oturum kaydedildi; sekme değişimi/görünürlük olaylarının eski
        // ilerlemeyi yeniden yazmasını engelle.
        this.isSessionSaved = true;

        // Otomatik kaydetme zamanlayıcısını durdur
        this.stopAutoSave();

        // beforeunload olayını kaldır
        this.removeBeforeUnloadListener();

        // Oturum kodunu göster
        $('#sessionCodeDisplay').text(this.sessionCode);
        const modal = new bootstrap.Modal($('#sessionCodeModal')[0]);
        modal.show();
    }

    // Timer handling
    startTimer() {
        if (!this.startTime) return;
        const maxDurationMs = (testConfig.maxDuration || 120) * 60 * 1000; // default 120 mins
        const update = () => {
            const now = new Date();
const elapsedMs = now - new Date(this.startTime);
const elapsedMin = Math.floor(elapsedMs / 60000);
const remainingMs = Math.max(maxDurationMs - elapsedMs, 0);
const remainingMin = Math.floor(remainingMs / 60000);
$('#timerContainer').text(`Geçen Süre: ${elapsedMin} dakika | Kalan Süre: ${remainingMin} dakika`);
if (remainingMs <= 0) {
    this.finishTest();
}

        };
        update(); // initial display
        this.timerInterval = setInterval(update, 1000);
    }
    stopTimer() {
        if (this.timerInterval) {
            clearInterval(this.timerInterval);
            this.timerInterval = null;
        }
    }

    startAutoSave() {
        const interval = testConfig?.autoSaveInterval || 30000;
        if (this.autoSaveTimer) {
            clearInterval(this.autoSaveTimer);
        }
        this.autoSaveTimer = setInterval(() => {
            if (this.sessionCode) {
                this.saveProgress();
                this.saveToDb(false).catch(error => {
                    console.warn('Otomatik kayıt başarısız:', error && error.message ? error.message : error);
                });
            } else {
                this.saveProgress();
            }
        }, interval);
        console.log('Otomatik kaydetme başlatıldı:', interval, 'ms');
        this.startTimer();
    }

    stopAutoSave() {
        if (this.autoSaveTimer) {
            clearInterval(this.autoSaveTimer);
            this.autoSaveTimer = null;
            console.log('Otomatik kaydetme durduruldu');
        }
    }

    saveProgress() {
        // Oturum kaydedildikten veya test tamamlandıktan sonra tekrar
        // yazma; yeni bir test başlatıldığında eski veriler geri gelmesin.
        if (this.isSessionSaved) return;

        const progress = {
            currentQuestionIndex: this.currentQuestionIndex,
            answers: this.answers,
            dontKnowCount: this.dontKnowCount,
            startTime: this.startTime,
            lastSaved: new Date().toISOString(),
            // İlerlemenin hangi katılımcıya ait olduğunu kaydet; böylece
            // farklı bir katılımcıyla yeni test başlatıldığında eski cevaplar
            // yüklenmez.
            tcNo: (typeof MMPIStorage !== 'undefined' ? MMPIStorage.getCurrentParticipantTcNo() : null),
            participantId: (typeof MMPIStorage !== 'undefined' ? MMPIStorage.getCurrentParticipantId() : null)
        };

        localStorage.setItem('mmpiTestProgress', JSON.stringify(progress));
    }

    async saveTestResults() {
        // Kişisel bilgileri al
        const personalInfo = JSON.parse(localStorage.getItem('mmpiPersonalInfo') || '{}');

        // Normalize edilmiş katılımcı bilgileri
        const normalizedInfo = {
            name: personalInfo.firstName,
            surname: personalInfo.lastName,
            birthDate: personalInfo.tcNo
        };

        const testResults = {
            testType: 'MMPI',
            version: '1.0',
            // Sonucun hangi katılımcıya ait olduğunu sakla. mmpi-test.html
            // aynı kişinin tamamlanmış testini bu alanla kontrol eder.
            tcNo: personalInfo.tcNo || null,
            participantId: localStorage.getItem('mmpiParticipantId'),
            answers: this.answers,
            dontKnowCount: this.dontKnowCount,
            startTime: this.startTime,
            endTime: this.endTime,
            createdAt: new Date().toISOString()
        };

        // localStorage'a kaydet
        localStorage.setItem('mmpiTestResults', JSON.stringify(testResults));

        // Tamamlanmış test bilgisini localStorage'a kaydet (tekrar test kontrolü için)
        if (normalizedInfo.name && normalizedInfo.surname && normalizedInfo.birthDate) {
            const completedTests = JSON.parse(localStorage.getItem('mmpiCompletedTests') || '[]');
            const completedTest = {
                name: normalizedInfo.name,
                surname: normalizedInfo.surname,
                birthDate: normalizedInfo.birthDate,
                created: new Date().toISOString(),
                status: 'completed'
            };

            // Aynı kişinin testi zaten varsa güncelle, yoksa ekle
            const existingIndex = completedTests.findIndex(test =>
                test.name === normalizedInfo.name &&
                test.surname === normalizedInfo.surname &&
                test.birthDate === normalizedInfo.birthDate
            );

            if (existingIndex >= 0) {
                completedTests[existingIndex] = completedTest;
            } else {
                completedTests.push(completedTest);
            }

            localStorage.setItem('mmpiCompletedTests', JSON.stringify(completedTests));
            console.log('Tamamlanmış test bilgisi localStorage\'a kaydedildi:', completedTest);
        }

        // Sunucuya tamamlandı olarak kaydet (participant_save RPC)
        console.log('Test sonuçları sunucuya kaydediliyor...');
        try {
            await this.saveToDb(true);
            console.log('Test sonuçları sunucuya başarıyla kaydedildi.');
        } catch (error) {
            console.error('Test sonuçları kaydedilemedi:', error);
            throw error;
        }

        return testResults;
    }

    // Yardımcı: UI değeri -> Görsel metin
    mapValueToDisplay(value) {
        if (value === 'true' || value === true) return 'Doğru';
        if (value === 'false' || value === false) return 'Yanlış';
        if (value === 'dont_know' || value === null) return 'Bilmiyorum';
        return undefined;
    }

    // Yardımcı: Görsel metin -> UI değeri
    mapDisplayToValue(display) {
        if (display === 'Doğru' || display === 'true' || display === true) return 'true';
        if (display === 'Yanlış' || display === 'false' || display === false) return 'false';
        if (display === 'Bilmiyorum' || display === 'dont_know' || display === null) return 'dont_know';
        return undefined;
    }

    showWarning(message) {
        const $warningDiv = $('#warningMessage');
        const $warningText = $('#warningText');

        if ($warningDiv.length && $warningText.length) {
            $warningText.text(message);
            $warningDiv.css('display', 'block');

            // 3 saniye sonra gizle
            setTimeout(() => {
                this.hideWarning();
            }, 3000);
        }
    }

    hideWarning() {
        const $warningDiv = $('#warningMessage');
        if ($warningDiv.length) {
            $warningDiv.css('display', 'none');
        }
    }

    // beforeunload event listener'ını kaldır
    removeBeforeUnloadListener() {
        this.stopAutoSave();
        if (this.beforeUnloadHandler) {
            window.removeEventListener('beforeunload', this.beforeUnloadHandler);
        }
    }

    editPersonalInfo() {
        // Mevcut kişisel bilgileri yükle
        const personalInfo = localStorage.getItem('mmpiPersonalInfo');

        // Modal'ı aç
        const modal = new bootstrap.Modal($('#editInfoModal')[0]);
        modal.show();

        // Orijinal TC No'yu sakla (güncelleme için)
        let originalTcNo = null;

        // Modal tamamen açıldıktan sonra form alanlarını doldur
        $('#editInfoModal').on('shown.bs.modal', () => {
            if (personalInfo) {
                const info = JSON.parse(personalInfo);

                // Orijinal TC No'yu sakla
                originalTcNo = info.tcNo;

                // Modal form alanlarını doldur
                $('#editFirstName').val(info.firstName || '');
                $('#editLastName').val(info.lastName || '');
                $('#editTcNo').val(info.tcNo || '');
                $('#editEmail').val(info.email || '');
                $('#editAge').val(info.age || '');
                // Gender değerini yeni formata dönüştür
                let genderValue = info.gender || '';
                if (genderValue === 'Erkek' || genderValue === 'erkek') {
                    genderValue = 'male';
                } else if (genderValue === 'Kadın' || genderValue === 'kadın') {
                    genderValue = 'female';
                }
                $('#editGender').val(genderValue);
                $('#editEducation').val(info.education || '');
                $('#editMaritalStatus').val(info.maritalStatus || '');
                $('#editProfession').val(info.profession || '');
                $('#editInstitutionCode').val(info.institutionCode || '');
                $('#editInstitutionName').val(info.institutionName || '');
            }
        });

        // Kaydet butonuna olay dinleyici ekle
        $('#savePersonalInfoBtn').off('click').on('click', () => {
            this.savePersonalInfoFromModal(modal, originalTcNo);
        });
    }

    async savePersonalInfoFromModal(modal, originalTcNo) {
        // Form verilerini al
        const formData = {
            firstName: $('#editFirstName').val().trim(),
            lastName: $('#editLastName').val().trim(),
            tcNo: $('#editTcNo').val().trim(),
            email: $('#editEmail').val().trim(),
            age: parseInt($('#editAge').val()),
            gender: $('#editGender').val(),
            education: $('#editEducation').val(),
            maritalStatus: $('#editMaritalStatus').val(),
            profession: $('#editProfession').val().trim(),
            institutionCode: $('#editInstitutionCode').val().trim(),
            institutionName: $('#editInstitutionName').val().trim()
        };

        // Basit validasyon
        if (!formData.firstName || !formData.lastName || !formData.tcNo ||
            !formData.age || !formData.gender || !formData.education || !formData.maritalStatus) {
            alert('Lütfen zorunlu alanları doldurun.');
            return;
        }

        // Yaş kontrolü
        if (formData.age < 16 || formData.age > 100) {
            alert('Yaş 16-100 arasında olmalıdır.');
            return;
        }

        // TC No kontrolü
        if (formData.tcNo.length !== 11 || !/^\d+$/.test(formData.tcNo)) {
            alert('TC Kimlik No 11 haneli olmalıdır.');
            return;
        }

        // Email validation
        if (formData.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) {
            alert('Geçerli bir e-posta adresi giriniz.');
            return;
        }

        // Cinsiyet değerini localStorage için veritabanı koduna çevir (male/female → erkek/kadin)
        const genderMap = { 'male': 'erkek', 'female': 'kadin', 'other': 'other' };
        formData.gender = genderMap[formData.gender] || formData.gender;

        // Verileri localStorage'a kaydet
        localStorage.setItem('mmpiPersonalInfo', JSON.stringify(formData));

        // PG_API'e de kaydet/güncelle
        try {
            await this.updatePostgreSQLRecord(formData, originalTcNo);
            console.log('Katılımcı bilgileri PG_API\'e güncellendi.');
        } catch (error) {
            console.error('PG_API güncelleme hatası:', error);
            // Hata durumunda da devam et
        }

        // Modal'ı kapat
        modal.hide();

        // Başarı mesajı
        //        alert('Kişisel bilgileriniz başarıyla güncellendi.');
    }

    async updatePostgreSQLRecord(participantData, originalTcNo = null) {
        if (typeof PG_API === 'undefined' || !PG_API) {
            throw new Error('Veritabanı bağlantısı bulunamadı.');
        }
        const token = localStorage.getItem('mmpiParticipantToken');
        if (!token) {
            throw new Error('Katılımcı oturumu bulunamadı.');
        }

        // Cinsiyet değerini veritabanı formatına çevir (male/female → erkek/kadin)
        const genderMap = { 'male': 'erkek', 'female': 'kadin', 'other': 'other' };
        const dbGender = genderMap[participantData.gender] || participantData.gender;

        const { data, error } = await PG_API.rpc('participant_update', {
            p_token: token,
            p_data: {
                firstName: participantData.firstName,
                lastName: participantData.lastName,
                email: participantData.email || '',
                gender: dbGender,
                age: participantData.age,
                institutionCode: participantData.institutionCode || '',
                profession: participantData.profession || '',
                education: participantData.education,
                maritalStatus: participantData.maritalStatus
            }
        });
        if (error) throw error;
        if (data && data.id) {
            localStorage.setItem('mmpiParticipantId', data.id);
        }
        return data;
    }
}

// Sayfa yüklendiğinde testi başlat
$(document).ready(function () {
    console.log('DOMContentLoaded event fired');

    // Test nesnesi oluştur
    window.mmpiTest = new MMPITest();

    // Sayfa kapatılmadan önce uyarı (sadece test devam ederken)
    window.mmpiTest.beforeUnloadHandler = function (e) {
        // Test tamamlanmışsa uyarı gösterme
        if (window.mmpiTest && window.mmpiTest.endTime) {
            return;
        }
        const confirmationMessage = 'Test devam ediyor. İlerlemenizi kaydetmek için "Kaydet ve Çık" butonunu kullanın.';
        e.returnValue = confirmationMessage;
        return confirmationMessage;
    };

    window.addEventListener('beforeunload', window.mmpiTest.beforeUnloadHandler);

    // Sayfa görünürlük değişikliklerini izle
    document.addEventListener('visibilitychange', function () {
        if (document.hidden) {
            // Sayfa gizlendiğinde ilerlemeyi kaydet
            if (window.mmpiTest) {
                window.mmpiTest.saveProgress();
            }
        }
    });
});

// Debug fonksiyonları (geliştirme için)
if (typeof window !== 'undefined') {
    window.mmpiDebug = {
        getCurrentQuestion: () => window.mmpiTest?.currentQuestionIndex,
        getAnswers: () => window.mmpiTest?.answers,
        getDontKnowCount: () => window.mmpiTest?.dontKnowCount,
        jumpToQuestion: (index) => {
            if (window.mmpiTest && index >= 0 && index < window.mmpiTest.questions.length) {
                window.mmpiTest.currentQuestionIndex = index;
                window.mmpiTest.displayQuestion();
                window.mmpiTest.updateProgress();
            }
        },
        getQuestions: () => window.mmpiTest?.questions,
        getTotalQuestions: () => window.mmpiTest?.questions.length || 0,
        isLoading: () => window.mmpiTest?.isLoading || false
    };
}
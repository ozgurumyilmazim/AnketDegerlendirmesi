// Page Permissions Helper
// Checks if current user has permission to access a page based on page_permissions table

async function checkPagePermission(pageName) {
    try {
        if (typeof window.AuthService === 'undefined' || typeof window.PG_API === 'undefined') {
            console.warn('AuthService veya PG_API bulunamadı, yetki kontrolü atlanıyor.');
            return false;
        }

        const { data: { session } } = await AuthService.getSession();
        if (!session || !session.user) {
            window.location.href = 'login.html';
            return false;
        }

        const userRole = await AuthService.getUserRole();
        if (!userRole) {
            console.warn('Kullanıcı rolü alınamadı, yetki kontrolü atlanıyor.');
            return false;
        }

        const { data, error } = await window.PG_API
            .from('page_permissions')
            .select('admin, psychologist')
            .eq('page_name', pageName)
            .maybeSingle();

        if (error) {
            console.error('Yetki kontrolü hatası:', error);
            return false;
        }

        if (!data) {
            showPagePermissionError('Bu sayfa için yetki tanımı bulunamadı. Yöneticinize başvurun.');
            return false;
        }

        const hasPermission = userRole === 'admin' ? data.admin : data.psychologist;

        if (!hasPermission) {
            showPagePermissionError('Bu sayfaya erişim yetkiniz bulunmamaktadır.');
            return false;
        }

        return true;
    } catch (err) {
        console.error('Yetki kontrolü hatası:', err);
        return false;
    }
}

function showPagePermissionError(message) {
    // Try Bootstrap toast first
    const successToast = document.getElementById('successToast');
    const errorToast = document.getElementById('errorToast');

    if (errorToast && typeof bootstrap !== 'undefined') {
        document.getElementById('errorToastBody').textContent = message;
        new bootstrap.Toast(errorToast, { delay: 3500 }).show();
    } else if (typeof showToast === 'function') {
        showToast('error', message);
    } else if (typeof showNotification === 'function') {
        showNotification(message, 'error');
    } else {
        alert(message);
    }

    setTimeout(() => {
        window.location.href = 'dashboard.html';
    }, 2000);
}

// ====================================================================
// Sidebar menu permissions
// Sidebar HTML is injected via innerHTML, so scripts inside sidebar.html
// do not run. Sidebar initialization and filtering live here instead.
// ====================================================================

const SIDEBAR_MENU_PERMISSIONS = {
    'nav-dashboard': 'dashboard',
    'nav-test-results': 'test-results',
    'nav-email-logs': 'email-logs',
    'nav-reports': 'reports',
    'nav-questions': 'questions',
    'nav-settings': 'settings'
};

function updateActiveSidebarLink() {
    const currentPage = window.location.pathname.split('/').pop();

    document.querySelectorAll('#sidebar .nav-link').forEach(link => {
        link.classList.remove('active');
    });

    switch (currentPage) {
        case 'dashboard.html':
            document.getElementById('nav-dashboard')?.classList.add('active');
            break;
        case 'test-results.html':
            document.getElementById('nav-test-results')?.classList.add('active');
            break;
        case 'email-logs.html':
            document.getElementById('nav-email-logs')?.classList.add('active');
            break;
        case 'reports.html':
            document.getElementById('nav-reports')?.classList.add('active');
            break;
        case 'questions.html':
            document.getElementById('nav-questions')?.classList.add('active');
            break;
        case 'setup.html':
            document.getElementById('nav-setup')?.classList.add('active');
            break;
        case 'settings.html':
        case 'settings-kvkk.html':
        case 'settings-admins.html':
        case 'settings-letters.html':
        case 'settings-notifications.html':
        case 'settings-pages.html':
        case 'settings-psychologists.html':
        case 'settings-media.html':
        case 'settings-categories.html':
        case 'settings-permissions.html':
        case 'settings-personal-info.html':
        case 'settings-debug.html':
        case 'settings-interpretations.html':
        case 'task-definitions.html':
            document.getElementById('nav-settings')?.classList.add('active');
            break;
    }
}

let pagePermissionsMapPromise = null;

async function getPagePermissionsMap() {
    if (pagePermissionsMapPromise) return pagePermissionsMapPromise;

    if (typeof window.PG_API === 'undefined') return null;

    pagePermissionsMapPromise = (async () => {
        try {
            const { data: permissions, error } = await window.PG_API
                .from('page_permissions')
                .select('page_name, admin, psychologist');

            if (error || !permissions) {
                console.warn('Sayfa yetkileri okunamadı:', error);
                pagePermissionsMapPromise = null;
                return null;
            }

            const permMap = {};
            permissions.forEach(p => {
                permMap[p.page_name] = p;
            });
            return permMap;
        } catch (err) {
            console.error('Sayfa yetkileri okuma hatası:', err);
            pagePermissionsMapPromise = null;
            return null;
        }
    })();

    return pagePermissionsMapPromise;
}

function isPageAllowed(pageName, userRole, permMap) {
    const perm = permMap ? permMap[pageName] : null;
    return !!perm && (userRole === 'admin' ? perm.admin === true : perm.psychologist === true);
}

async function filterMenuByPermissions() {
    try {
        if (typeof window.AuthService === 'undefined' || typeof window.PG_API === 'undefined') {
            return;
        }

        const menuIds = Object.keys(SIDEBAR_MENU_PERMISSIONS);
        if (!menuIds.some(id => document.getElementById(id))) {
            return;
        }

        const userRole = await window.AuthService.getUserRole();
        if (!userRole) return;

        const permMap = await getPagePermissionsMap();
        if (!permMap) return;

        Object.entries(SIDEBAR_MENU_PERMISSIONS).forEach(([navId, pageName]) => {
            if (!isPageAllowed(pageName, userRole, permMap)) {
                const el = document.getElementById(navId);
                if (el) {
                    el.closest('li')?.remove();
                }
            }
        });
    } catch (err) {
        console.error('Menü yetki filtresi hatası:', err);
    }
}

// Hides elements marked with data-page-permission="<page_name>" or data-admin-only
// when the current user is not allowed to access the corresponding page.
async function filterElementsByPagePermissions() {
    try {
        const elements = document.querySelectorAll('[data-page-permission], [data-admin-only]');
        if (!elements.length) return;

        if (typeof window.AuthService === 'undefined') return;

        const userRole = await window.AuthService.getUserRole();
        if (!userRole) return;

        let permMap = null;
        if (document.querySelector('[data-page-permission]')) {
            permMap = await getPagePermissionsMap();
            if (!permMap) return;
        }

        elements.forEach(el => {
            let allowed;
            if (el.hasAttribute('data-admin-only')) {
                allowed = userRole === 'admin';
            } else {
                const pageName = el.getAttribute('data-page-permission');
                allowed = isPageAllowed(pageName, userRole, permMap);
            }
            if (!allowed) {
                el.remove();
            }
        });
    } catch (err) {
        console.error('Sayfa yetki filtresi hatası:', err);
    }
}

function toggleSidebar() {
    const sidebar = document.getElementById('sidebar');
    const mainContent = document.getElementById('mainContent');
    if (!sidebar) return;

    if (window.innerWidth <= 768) {
        sidebar.classList.toggle('show');
    }
}

function collapseSidebar() {
    const sidebar = document.getElementById('sidebar');
    const mainContent = document.getElementById('mainContent');
    if (!sidebar || !mainContent) return;

    sidebar.classList.toggle('collapsed');
    mainContent.classList.toggle('expanded');
}

(function initSidebar() {
    let sidebarRunInProgress = false;

    const runSidebarSetup = async () => {
        if (sidebarRunInProgress) return;
        sidebarRunInProgress = true;
        try {
            updateActiveSidebarLink();
            await filterMenuByPermissions();
        } finally {
            sidebarRunInProgress = false;
        }
    };

    const observeSidebarContainer = () => {
        const container = document.getElementById('sidebar-container');
        if (!container) return;

        if (container.children.length > 0) {
            runSidebarSetup();
            return;
        }

        const observer = new MutationObserver(() => {
            if (container.children.length > 0) {
                observer.disconnect();
                runSidebarSetup();
            }
        });
        observer.observe(container, { childList: true });
    };

    const start = () => {
        observeSidebarContainer();
        filterElementsByPagePermissions();
        // Sidebar rendered directly in the page (not via #sidebar-container)
        if (document.getElementById('sidebar') && !document.getElementById('sidebar-container')) {
            runSidebarSetup();
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }
})();

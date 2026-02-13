// AyurSutra global JS
(function(){
  const $ = (sel, ctx=document) => ctx.querySelector(sel);
  const $$ = (sel, ctx=document) => Array.from(ctx.querySelectorAll(sel));

  // Notification bell toggle
  const bell = $('.bell');
  const sheet = $('#notify-sheet');
  if (bell && sheet) {
    bell.addEventListener('click', () => {
      sheet.classList.toggle('open');
    });
    document.addEventListener('click', (e) => {
      if (!sheet.contains(e.target) && !bell.contains(e.target)) {
        sheet.classList.remove('open');
      }
    });
  }

  // Quick book button
  const quickBook = $('#quick-book');
  if (quickBook) {
    quickBook.addEventListener('click', () => {
      window.location.href = 'contact.html#book';
    });
  }

  // Simple mock charts using Chart.js if available
  function initCharts(){
    if (!window.Chart) return;
    $$('.chart-canvas').forEach((canvas) => {
      const type = canvas.dataset.type || 'line';
      const ctx = canvas.getContext('2d');
      const dataPoints = [12, 19, 15, 22, 28, 33, 40];
      const colors = {
        green: { bg: 'rgba(76,175,80,0.2)', border: '#4CAF50' },
        orange: { bg: 'rgba(255,152,0,0.2)', border: '#FF9800' }
      };
      if (type === 'line') {
        new Chart(ctx, {
          type: 'line',
          data: {
            labels: ['W1','W2','W3','W4','W5','W6','W7'],
            datasets: [{
              label: 'Recovery',
              data: dataPoints,
              borderColor: colors.green.border,
              backgroundColor: colors.green.bg,
              borderWidth: 2,
              tension: 0.35,
              fill: true,
              pointRadius: 0
            }]
          },
          options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } }, plugins: { legend: { display: false } } }
        });
      } else if (type === 'pie') {
        new Chart(ctx, {
          type: 'pie',
          data: {
            labels: ['Completed', 'Remaining'],
            datasets: [{
              data: [72, 28],
              backgroundColor: [colors.green.border, colors.orange.border]
            }]
          },
          options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } }
        });
      }
    });
  }

  // Notification channel toggles preview
  function initNotificationToggles(){
    $$('.channel-toggle').forEach(toggle => {
      toggle.addEventListener('change', () => {
        const target = document.getElementById(toggle.dataset.target || '');
        if (target) {
          target.style.display = toggle.checked ? 'block' : 'none';
        }
      });
      // initialize state
      const target = document.getElementById(toggle.dataset.target || '');
      if (target) target.style.display = toggle.checked ? 'block' : 'none';
    });
  }

  // Simple mobile nav collapse (if needed)
  function initMobileNav(){
    const menuBtn = $('#menu-btn');
    const links = $('#nav-links');
    if (menuBtn && links) {
      menuBtn.addEventListener('click', ()=>{
        links.classList.toggle('active');
      });
    }
  }

  // Booking form submission handler
  function initBookingForm(){
    const bookingForm = $('#bookingForm');
    const bookingMessage = $('#bookingMessage');

    if (bookingForm && bookingMessage) {
      bookingForm.addEventListener('submit', (event) => {
        event.preventDefault(); 
        
        bookingMessage.style.display = 'block';
        
        setTimeout(() => {
          bookingForm.reset();
        }, 500);
      });
      
      const closeBtn = bookingMessage.querySelector('.close-btn');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => {
          bookingMessage.style.display = 'none';
        });
      }
    }
  }

  // Demo form submission handler
  function initDemoForm(){
    const demoForm = $('#demoForm');
    const demoMessage = $('#demoMessage');

    if (demoForm && demoMessage) {
      demoForm.addEventListener('submit', (event) => {
        event.preventDefault();
        
        demoMessage.style.display = 'block';
        
        setTimeout(() => {
          demoForm.reset();
        }, 500);
      });
      
      const closeBtn = demoMessage.querySelector('.close-btn');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => {
          demoMessage.style.display = 'none';
        });
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    initCharts();
    initNotificationToggles();
    initMobileNav();
    initBookingForm();
    initDemoForm();
  });
})();
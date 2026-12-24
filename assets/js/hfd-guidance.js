(() => {
  "use strict";

  const PAGE_GUIDES = {
    "index": {
      title: ["Welcome to HFD", "مرحبًا بك في HFD"],
      purpose: ["Explore HFD furniture and find pieces for your home.", "اكتشف أثاث HFD واختر القطع المناسبة لمنزلك."],
      steps: [
        ["Browse collections or search for an item.", "تصفّح المجموعات أو ابحث عن قطعة."],
        ["Open a product to check its details and options.", "افتح المنتج لمراجعة التفاصيل والخيارات."],
        ["Add chosen items to your bag and review them before checkout.", "أضف اختياراتك إلى السلة وراجعها قبل إتمام الطلب."]
      ]
    },
    "shop": {
      title: ["Shop HFD", "تسوّق من HFD"],
      purpose: ["Browse furniture, narrow the list with filters, and open an item to see its details.", "تصفّح الأثاث واستخدم عوامل التصفية ثم افتح المنتج لمراجعة تفاصيله."],
      steps: [
        ["Search or filter the catalogue.", "ابحث في المنتجات أو صفِّ النتائج."],
        ["Open an item to review its options and availability.", "افتح المنتج لمراجعة الخيارات والتوفّر."],
        ["Add an item to your bag when you are ready.", "أضف المنتج إلى السلة عندما تكون مستعدًا."]
      ]
    },
    "product": {
      title: ["Product details", "تفاصيل المنتج"],
      purpose: ["Review a product's description, options, and availability before choosing it.", "راجع وصف المنتج وخياراته وتوفّره قبل اختياره."],
      steps: [
        ["Choose any available size or colour options.", "اختر المقاس أو اللون من الخيارات المتاحة."],
        ["Check the product details and price.", "تحقّق من تفاصيل المنتج وسعره."],
        ["Add it to your bag or save it to your wishlist.", "أضفه إلى السلة أو احفظه في قائمة الرغبات."]
      ]
    },
    "cart": {
      title: ["Your shopping bag", "سلة مشترياتك"],
      purpose: ["Review items and quantities before moving to checkout.", "راجع المنتجات والكميات قبل الانتقال لإتمام الطلب."],
      steps: [
        ["Check each item and its selected options.", "تحقّق من كل منتج وخياراته."],
        ["Update quantities or remove items if needed.", "عدّل الكميات أو احذف ما لا تحتاجه."],
        ["Continue to checkout when the bag is ready.", "انتقل لإتمام الطلب عندما تصبح السلة جاهزة."]
      ]
    },
    "checkout": {
      title: ["Checkout", "إتمام الطلب"],
      purpose: ["Provide delivery and payment details, then review the order before confirming.", "أدخل بيانات التوصيل والدفع ثم راجع الطلب قبل تأكيده."],
      steps: [
        ["Enter the requested contact and delivery details.", "أدخل بيانات التواصل والتوصيل المطلوبة."],
        ["Choose from the payment options shown.", "اختر طريقة الدفع من الخيارات المعروضة."],
        ["Review the total and confirm only when everything is correct.", "راجع الإجمالي وأكّد الطلب بعد التأكد من صحة البيانات."]
      ]
    },
    "login": {
      title: ["Sign in", "تسجيل الدخول"],
      purpose: ["Sign in to access your HFD account and saved customer work.", "سجّل الدخول للوصول إلى حساب HFD وأعمالك المحفوظة."],
      steps: [
        ["Enter the email address used for your HFD account.", "أدخل البريد الإلكتروني المرتبط بحساب HFD."],
        ["Enter your password and submit the form.", "أدخل كلمة المرور ثم أرسل النموذج."],
        ["Use the account recovery link if you cannot sign in.", "استخدم رابط استعادة الحساب إذا تعذّر تسجيل الدخول."]
      ]
    },
    "register": {
      title: ["Create an account", "إنشاء حساب"],
      purpose: ["Create an HFD account to save your customer details and designs.", "أنشئ حساب HFD لحفظ بياناتك وتصميماتك."],
      steps: [
        ["Enter the requested account details.", "أدخل بيانات الحساب المطلوبة."],
        ["Choose a password you can keep secure.", "اختر كلمة مرور يمكنك حفظها بأمان."],
        ["Submit the form and follow any confirmation shown.", "أرسل النموذج واتبع تعليمات التأكيد الظاهرة."]
      ]
    },
    "account": {
      title: ["Your HFD account", "حساب HFD"],
      purpose: ["Review your account information and available customer activity.", "راجع معلومات حسابك وأنشطة العملاء المتاحة."],
      steps: [
        ["Choose the account section you want to review.", "اختر قسم الحساب الذي تريد مراجعته."],
        ["Save changes only after checking the updated details.", "احفظ التغييرات بعد مراجعة البيانات المحدّثة."]
      ]
    },
    "wishlist": {
      title: ["Your wishlist", "قائمة رغباتك"],
      purpose: ["Keep products you may want to revisit or compare later.", "احتفظ بالمنتجات التي قد ترغب في الرجوع إليها أو مقارنتها لاحقًا."],
      steps: [
        ["Open a saved product to review its details.", "افتح المنتج المحفوظ لمراجعة تفاصيله."],
        ["Remove items you no longer want to keep.", "احذف المنتجات التي لم تعد ترغب في حفظها."],
        ["Move an item to your bag when you are ready.", "أضف المنتج إلى السلة عندما تكون مستعدًا."]
      ]
    },
    "ai-studio": {
      title: ["AI Room Designer", "مصمم الغرف بالذكاء الاصطناعي"],
      purpose: ["Create a visual room concept using the room details and HFD products you choose.", "أنشئ تصورًا بصريًا للغرفة باستخدام تفاصيلها ومنتجات HFD التي تختارها."],
      steps: [
        ["Add a room image or source, then choose room and rendering preferences.", "أضف صورة أو مصدرًا للغرفة ثم اختر تفضيلات الغرفة والعرض."],
        ["Select HFD products and describe the design you want.", "اختر منتجات HFD واكتب وصف التصميم المطلوب."],
        ["Review the generated concept; refine or download it if the available actions fit your needs.", "راجع التصور الناتج وعدّله أو نزّله إذا كانت الخيارات المتاحة مناسبة."]
      ]
    },
    "blog": {
      title: ["HFD Journal", "مجلة HFD"],
      purpose: ["Explore home ideas, useful guidance, and stories from HFD.", "اكتشف أفكارًا للمنزل وإرشادات مفيدة وقصص HFD."],
      steps: [
        ["Browse the available stories.", "تصفّح المقالات المتاحة."],
        ["Open a story to read the full article.", "افتح المقال لقراءة النص كاملًا."]
      ]
    },
    "blog-detail": {
      title: ["HFD Journal story", "مقال من مجلة HFD"],
      purpose: ["Read this article for ideas and information; use the journal link to browse other stories.", "اقرأ المقال للأفكار والمعلومات، واستخدم رابط المجلة لتصفّح مقالات أخرى."],
      steps: [
        ["Read the article and any related guidance.", "اقرأ المقال والإرشادات المرتبطة به."],
        ["Use the journal navigation to return to the story list.", "استخدم رابط المجلة للعودة إلى قائمة المقالات."]
      ]
    },
    "contact": {
      title: ["Contact HFD", "تواصل مع HFD"],
      purpose: ["Send HFD a question or request using the contact options shown.", "أرسل إلى HFD سؤالًا أو طلبًا باستخدام خيارات التواصل المعروضة."],
      steps: [
        ["Choose the contact method that works for you.", "اختر وسيلة التواصل المناسبة لك."],
        ["Include the details needed to understand your request.", "أضف التفاصيل اللازمة لفهم طلبك."]
      ]
    },
    "about": {
      title: ["About HFD", "عن HFD"],
      purpose: ["Learn about HFD and the ideas behind its furniture and services.", "تعرّف على HFD والأفكار وراء أثاثها وخدماتها."],
      steps: [
        ["Read the page sections for information about HFD.", "اقرأ أقسام الصفحة للتعرّف على HFD."],
        ["Use the site navigation to browse products or services.", "استخدم تنقّل الموقع لتصفّح المنتجات أو الخدمات."]
      ]
    },
    "not-found": {
      title: ["Page not found", "الصفحة غير موجودة"],
      purpose: ["This address may have changed. Use the links to return to HFD pages.", "ربما تغيّر هذا العنوان. استخدم الروابط للعودة إلى صفحات HFD."]
    }
  };

  const COLLECTION_PAGES = new Set([
    "accessories", "arm-chair", "bed", "bedroom", "bench", "children-bedrooms",
    "coffee-table", "console", "decoration", "dining-chair", "dining-room",
    "dining-table", "lighting", "living-room", "mirror", "mirrors", "nightstand",
    "ottomans", "outdoor", "poufs", "seating", "side-boards", "side-table",
    "sofa", "table", "table-lamp", "tv-unit", "tv-units", "vases-pots"
  ]);
  const TIP_RULES = [
    [/add to (?:cart|bag)|add to shopping bag/i, ["Adds this product to your shopping bag. You can review or remove it there.", "يضيف هذا المنتج إلى سلة مشترياتك. يمكنك مراجعته أو حذفه من السلة."]],
    [/wishlist|save for later/i, ["Saves or removes this product from your wishlist so you can return to it later.", "يحفظ هذا المنتج في قائمة رغباتك أو يزيله منها لتعود إليه لاحقًا."]],
    [/checkout|place order|confirm order/i, ["Moves to order review or confirms the order. Check the displayed details before the final confirmation.", "ينقلك إلى مراجعة الطلب أو يؤكّده. راجع التفاصيل المعروضة قبل التأكيد النهائي."]],
    [/upload/i, ["Choose and upload the selected file(s). Check the accepted formats and size limits shown beside the control.", "اختر الملفات وارفعها. تحقّق من الصيغ والأحجام المقبولة الموضّحة بجانب عنصر الرفع."]],
    [/analy[sz]e files|retry analysis/i, ["Resumes saved file processing, retries failed files, and opens the results for review. It does not approve suggestions.", "يتابع معالجة الملفات المحفوظة أو يعيد محاولة الملفات الفاشلة ويفتح النتائج للمراجعة، ولا يعتمد الاقتراحات."]],
    [/generate|refine/i, ["Starts a visual design job using the settings shown. Review provider notices before submitting.", "يبدأ مهمة تصميم بصري باستخدام الإعدادات الظاهرة. راجع تنبيهات الخدمة قبل الإرسال."]],
    [/approve|confirm/i, ["Records your confirmation for the item shown. Review the source and details first; approval may be saved to your account.", "يسجّل تأكيدك للعنصر المعروض. راجع المصدر والتفاصيل أولًا؛ فقد يُحفظ الاعتماد في حسابك."]],
    [/delete permanently/i, ["Permanently removes the selected item after confirmation. This action may not be reversible.", "يحذف العنصر المحدد نهائيًا بعد التأكيد. قد لا يمكن التراجع عن هذا الإجراء."]],
    [/archive/i, ["Hides this item from active work while keeping its saved history. It can be restored where that option is available.", "يُخرج هذا العنصر من العمل النشط مع الاحتفاظ بسجله المحفوظ. يمكن استعادته إذا كان الخيار متاحًا."]],
    [/restore/i, ["Returns this saved item to active work.", "يعيد هذا العنصر المحفوظ إلى العمل النشط."]],
    [/search/i, ["Enter a word or phrase to find matching items.", "أدخل كلمة أو عبارة للعثور على العناصر المطابقة."]],
    [/filter|category|sort/i, ["Changes which items are shown or how they are ordered. You can change this choice again.", "يغيّر العناصر المعروضة أو ترتيبها. يمكنك تعديل هذا الاختيار مرة أخرى."]],
    [/open|view|review|details/i, ["Opens the selected item so you can review its details.", "يفتح العنصر المحدد لتتمكن من مراجعة تفاصيله."]],
    [/save/i, ["Saves the information entered in this section. Review it before continuing.", "يحفظ المعلومات المدخلة في هذا القسم. راجعها قبل المتابعة."]],
    [/remove|cancel/i, ["Removes or cancels the selected item or action. Check the message shown before continuing.", "يزيل العنصر أو يلغي الإجراء المحدد. تحقّق من الرسالة المعروضة قبل المتابعة."]],
    [/login|sign in/i, ["Opens the sign-in flow for your HFD account.", "يفتح خطوات تسجيل الدخول إلى حساب HFD."]],
    [/register|create account/i, ["Starts creating an HFD account using the information in this form.", "يبدأ إنشاء حساب HFD باستخدام المعلومات المدخلة في هذا النموذج."]]
  ];

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const state = {
    language: /^ar(?:-|$)/i.test(navigator.language || "") ? "ar" : "en",
    pageKey: "",
    pageGuide: null,
    targetList: [],
    targetIndex: -1,
    storageScope: "device"
  };
  const tips = new WeakMap();
  let storageWarningShown = false;

  function storageGet(key) {
    try { return window.localStorage.getItem(key); }
    catch {
      if (!storageWarningShown) console.warn("HFD guidance preferences are unavailable in this browser.");
      storageWarningShown = true;
      return null;
    }
  }

  function storageSet(key, value) {
    try { window.localStorage.setItem(key, value); }
    catch {
      if (!storageWarningShown) console.warn("HFD guidance preferences could not be saved in this browser.");
      storageWarningShown = true;
    }
  }

  function filePageKey() {
    const path = window.location.pathname.split("/").pop() || "index.html";
    return String(document.body?.dataset.page || path.replace(/\.html?$/i, "")).toLowerCase();
  }

  function getPageGuide() {
    const file = (window.location.pathname.split("/").pop() || "index.html").toLowerCase();
    const fileKey = file.replace(/\.html?$/i, "");
    const aliases = {
      "cart-original": "cart",
      "index-2": "index",
      "index-3": "index",
      "index-original": "index",
      "shop-detail": "product",
      "shop-detail-original": "product",
      "shop-original": "shop"
    };
    const key = [state.pageKey, aliases[fileKey] || fileKey].find(candidate => PAGE_GUIDES[candidate] || COLLECTION_PAGES.has(candidate)) || fileKey;
    if (PAGE_GUIDES[key]) return PAGE_GUIDES[key];
    if (COLLECTION_PAGES.has(key)) {
      const heading = $("main h1, h1")?.textContent?.trim() || key.replaceAll("-", " ");
      return {
        title: [heading, "تصفّح مجموعة HFD"],
        purpose: [`Explore ${heading} and compare the available HFD products.`, `تصفّح ${heading} وقارن منتجات HFD المتاحة.`],
        steps: [
          ["Browse the listed items or use available filters.", "تصفّح المنتجات أو استخدم عوامل التصفية المتاحة."],
          ["Open an item to review its details and options.", "افتح المنتج لمراجعة تفاصيله وخياراته."],
          ["Add a chosen item to your bag when ready.", "أضف المنتج الذي اخترته إلى السلة عندما تكون مستعدًا."]
        ]
      };
    }
    const heading = $("main h1, h1")?.textContent?.trim() || document.title.split("|")[0].trim();
    return {
      title: [heading || "HFD", heading || "HFD"],
      purpose: [`Use this page to review ${heading || "the information shown"} and choose an available next action.`, `استخدم هذه الصفحة لمراجعة ${heading || "المعلومات المعروضة"} واختيار الإجراء التالي المتاح.`],
      steps: [
        ["Read the page instructions and review the information shown.", "اقرأ تعليمات الصفحة وراجع المعلومات المعروضة."],
        ["Use the labelled controls to continue or change your choices.", "استخدم عناصر التحكم ذات التسميات للمتابعة أو تعديل اختياراتك."]
      ]
    };
  }

  function currentLanguage() {
    const selected = storageGet(`hfd.guidance.language.v1:${state.storageScope}`);
    if (selected === "ar" || selected === "en") return selected;
    return /^ar(?:-|$)/i.test(navigator.language || "") ? "ar" : "en";
  }

  function controlLabel(element) {
    const aria = element.getAttribute("aria-label");
    if (aria) return aria.trim();
    const explicit = element.getAttribute("data-hfd-guidance-label");
    if (explicit) return explicit.trim();
    if (element.labels?.length) {
      const label = Array.from(element.labels).map(item => item.textContent.trim()).filter(Boolean).join(" ");
      if (label) return label;
    }
    const text = String(element.innerText || element.textContent || "").replace(/\s+/g, " ").trim();
    if (text) return text;
    return String(element.getAttribute("placeholder") || element.getAttribute("name") || element.getAttribute("alt") || "").trim();
  }

  function controlTip(element, language = state.language) {
    const explicit = element.getAttribute(`data-hfd-guidance-tip-${language}`);
    if (explicit) return explicit;
    const label = controlLabel(element);
    if (!label || element.closest("[data-hfd-guidance-widget]")) return "";
    for (const [pattern, messages] of TIP_RULES) {
      if (pattern.test(label)) return messages[language === "ar" ? 1 : 0];
    }
    const tag = element.tagName.toLowerCase();
    if (tag === "a") {
      return language === "ar" ? `يفتح ${label}.` : `Opens ${label}.`;
    }
    if (tag === "select" || element.matches("input, textarea")) {
      return language === "ar"
        ? `اختر أو أدخل ${label} لاستخدامه في هذا النموذج.`
        : `Choose or enter ${label} for use in this form.`;
    }
    if (element.getAttribute("role") === "tab") {
      return language === "ar" ? `يعرض قسم ${label} ضمن مساحة العمل الحالية.` : `Shows the ${label} section in the current workspace.`;
    }
    return language === "ar" ? `استخدم هذا الزر لتنفيذ الإجراء: ${label}.` : `Use this button to perform: ${label}.`;
  }

  function interactiveControls() {
    return $$('button, a[href], input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"]')
      .filter(element => !element.closest("[aria-hidden='true'], [hidden]") && !element.hasAttribute("data-hfd-guidance-ignore"));
  }

  function scanControls() {
    for (const element of interactiveControls()) {
      const english = controlTip(element, "en");
      const arabic = controlTip(element, "ar");
      tips.set(element, { en: english, ar: arabic });
      const activeTip = state.language === "ar" ? arabic : english;
      if (activeTip && (!element.hasAttribute("aria-description") || element.dataset.hfdGuidanceDescription)) {
        element.setAttribute("aria-description", activeTip);
        element.dataset.hfdGuidanceDescription = "true";
      }
      if (element.hasAttribute("title") && !element.matches("iframe")) {
        element.removeAttribute("title");
      }
    }
  }

  function pageStorageKey() {
    return `hfd.guidance.seen.v1:${state.storageScope}:${state.pageKey}`;
  }

  function setText(element, pair) {
    if (element) element.textContent = pair[state.language === "ar" ? 1 : 0] || pair[0] || "";
  }

  function describeWidgetControl(selector, english, arabic) {
    const element = $(selector);
    if (!element) return;
    const description = state.language === "ar" ? arabic : english;
    element.setAttribute("aria-description", description);
  }

  function updatePanel() {
    const panel = $("#hfd-guidance-panel");
    const guide = state.pageGuide;
    if (!panel || !guide) return;
    panel.dir = state.language === "ar" ? "rtl" : "ltr";
    setText($("#hfd-guidance-title"), guide.title);
    setText($("#hfd-guidance-purpose"), guide.purpose);
    const steps = $("#hfd-guidance-steps");
    steps.replaceChildren(...guide.steps.map(step => {
      const li = document.createElement("li");
      li.textContent = step[state.language === "ar" ? 1 : 0] || step[0];
      return li;
    }));

    for (const element of $$("[data-hfd-guidance-en][data-hfd-guidance-ar]")) {
      const text = element.dataset[state.language === "ar" ? "hfdGuidanceAr" : "hfdGuidanceEn"];
      if (element.textContent !== text) element.textContent = text;
      element.dir = state.language === "ar" ? "rtl" : "ltr";
    }
    const widget = $("[data-hfd-guidance-widget]");
    if (widget) widget.dir = state.language === "ar" ? "rtl" : "ltr";
    scanControls();

    const list = $("#hfd-guidance-control-list");
    const uniqueTips = new Map();
    for (const element of interactiveControls()) {
      const label = controlLabel(element);
      const description = tips.get(element)?.[state.language];
      if (label && description) uniqueTips.set(`${label.toLowerCase()}|${description}`, { label, description });
    }
    list.replaceChildren(...Array.from(uniqueTips.values()).map(item => {
      const li = document.createElement("li");
      const strong = document.createElement("strong");
      strong.textContent = item.label;
      const text = document.createElement("span");
      text.textContent = item.description;
      li.append(strong, text);
      return li;
    }));
    $("#hfd-guidance-language").textContent = state.language === "ar" ? "English" : "العربية";
    $("#hfd-guidance-kicker").textContent = state.language === "ar" ? "مساعدة ونصائح" : "HELP & TIPS";
    $("#hfd-guidance-intro").textContent = state.language === "ar"
      ? "مرحبًا! إليك طريقة سريعة لاستخدام هذه الصفحة. يمكنك فتح هذه النصائح لاحقًا من زر المساعدة."
      : "Welcome! Here is a quick guide to this page. Reopen these tips any time from the Help button.";
    $("#hfd-guidance-controls-title").textContent = state.language === "ar" ? "شرح الأزرار وعناصر التحكم" : "Button and control tips";
    $("#hfd-guidance-walkthrough").textContent = state.language === "ar" ? "أرني كيف" : "Show me how";
    const helpButton = $("#hfd-guidance-help");
    helpButton.textContent = state.language === "ar" ? "مساعدة / نصائح" : "Help / Tips";
    helpButton.setAttribute("aria-label", state.language === "ar" ? "افتح المساعدة والنصائح" : "Open help and tips");
    describeWidgetControl("#hfd-guidance-help",
      "Opens the page guide, control tips, and walkthrough.",
      "يفتح شرح الصفحة ونصائح عناصر التحكم والجولة الإرشادية.");
    describeWidgetControl("#hfd-guidance-close",
      "Closes the help panel without leaving the page.",
      "يغلق لوحة المساعدة دون مغادرة الصفحة.");
    describeWidgetControl("#hfd-guidance-walkthrough",
      "Starts or advances a guided tour through the available page controls.",
      "يبدأ أو يتابع جولة إرشادية بالعناصر المتاحة على هذه الصفحة.");
    describeWidgetControl("#hfd-guidance-language",
      "Changes the guidance language only; it does not translate the rest of the website.",
      "يغيّر لغة الإرشادات فقط، ولا يغيّر لغة بقية الموقع.");
    $("#hfd-guidance-intro").hidden = storageGet(pageStorageKey()) === "seen";
    updateTourControls();
  }

  function createWidget() {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = new URL("assets/css/hfd-guidance.css", document.baseURI).href;
    document.head.appendChild(link);

    const widget = document.createElement("aside");
    widget.dataset.hfdGuidanceWidget = "true";
    widget.innerHTML = `
      <button id="hfd-guidance-help" type="button" aria-expanded="false" aria-controls="hfd-guidance-panel"></button>
      <section id="hfd-guidance-panel" hidden aria-labelledby="hfd-guidance-title">
        <div class="hfd-guidance-panel-head">
          <div><p class="hfd-guidance-kicker" id="hfd-guidance-kicker"></p><h2 id="hfd-guidance-title"></h2></div>
          <button id="hfd-guidance-close" type="button" aria-label="Close help">×</button>
        </div>
        <div id="hfd-guidance-intro" class="hfd-guidance-intro" hidden></div>
        <p id="hfd-guidance-purpose"></p>
        <ol id="hfd-guidance-steps"></ol>
        <div class="hfd-guidance-actions">
          <button id="hfd-guidance-walkthrough" type="button"></button>
          <button id="hfd-guidance-language" type="button"></button>
        </div>
        <p id="hfd-guidance-walkthrough-status" class="hfd-guidance-walkthrough-status" role="status" aria-live="polite"></p>
        <details class="hfd-guidance-controls">
          <summary id="hfd-guidance-controls-title"></summary>
          <ul id="hfd-guidance-control-list"></ul>
        </details>
      </section>`;
    const footer = $(".site-footer");
    (footer || document.body).appendChild(widget);
    const socialShortcut = $(".hfd-social-shortcut");
    const socialMain = socialShortcut?.querySelector(".hfd-social-main");
    const socialLinks = socialShortcut?.querySelector(".hfd-social-links");
    const updateFooterPosition = () => {
      if (!socialShortcut) return;
      const mainRect = socialMain?.getBoundingClientRect();
      const shortcutRect = socialShortcut.getBoundingClientRect();
      const mainHeight = Math.ceil(mainRect?.height || shortcutRect.height);
      const mainWidth = Math.ceil(mainRect?.width || shortcutRect.width);
      let stackHeight = mainHeight;
      if (socialShortcut.classList.contains("is-open") && socialLinks) {
        const linksHeight = Math.ceil(socialLinks.getBoundingClientRect().height);
        const gap = Number.parseFloat(window.getComputedStyle(socialShortcut).rowGap) || 0;
        stackHeight += linksHeight + gap;
      }
      widget.style.setProperty("--hfd-guidance-social-height", `${stackHeight}px`);
      widget.style.setProperty("--hfd-guidance-social-width", `${mainWidth}px`);
      widget.style.setProperty("--hfd-guidance-social-main-height", `${mainHeight}px`);
    };
    updateFooterPosition();
    window.addEventListener("resize", updateFooterPosition);
    if (socialShortcut && typeof ResizeObserver === "function") {
      const resizeObserver = new ResizeObserver(updateFooterPosition);
      resizeObserver.observe(socialShortcut);
      if (socialMain) resizeObserver.observe(socialMain);
      if (socialLinks) resizeObserver.observe(socialLinks);
    }
    if (socialShortcut) {
      new MutationObserver(updateFooterPosition).observe(socialShortcut, {
        attributes: true,
        attributeFilter: ["class"]
      });
    }
    document.documentElement.dataset.hfdGuidancePlacement = socialShortcut
      ? "footer-beside-social-shortcut"
      : footer ? "footer-corner" : "corner";

    const helpButton = $("#hfd-guidance-help");
    const panel = $("#hfd-guidance-panel");
    const closeIfOutside = event => {
      if (!panel.hidden && !widget.contains(event.target)) closePanel();
    };
    $("#hfd-guidance-close").addEventListener("click", closePanel);
    helpButton.addEventListener("click", () => panel.hidden ? openPanel() : closePanel());
    $("#hfd-guidance-language").addEventListener("click", () => {
      state.language = state.language === "ar" ? "en" : "ar";
      storageSet(`hfd.guidance.language.v1:${state.storageScope}`, state.language);
      updatePanel();
      if (state.targetIndex >= 0) showTourTarget();
      window.dispatchEvent(new CustomEvent("hfd:guidance-language-change", { detail: { language: state.language } }));
    });
    $("#hfd-guidance-walkthrough").addEventListener("click", () => {
      if (state.targetIndex >= 0) nextTourTarget();
      else startWalkthrough();
    });
    document.addEventListener("pointerdown", closeIfOutside);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape") closePanel();
    });
    const observer = new MutationObserver(records => {
      const hasPageChanges = records.some(record => {
        if (record.target.nodeType === 1 && record.target.closest("[data-hfd-guidance-widget]")) return false;
        return record.type === "attributes" || Array.from(record.addedNodes).some(node =>
          node.nodeType !== 1 || !node.closest("[data-hfd-guidance-widget]")
        );
      });
      if (hasPageChanges) {
        scanControls();
        if (!panel.hidden) updatePanel();
      }
    });
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "aria-hidden"]
    });

    updatePanel();
  }

  function openPanel() {
    const panel = $("#hfd-guidance-panel");
    if (!panel) return;
    panel.hidden = false;
    $("#hfd-guidance-help").setAttribute("aria-expanded", "true");
    updatePanel();
  }

  function closePanel() {
    const panel = $("#hfd-guidance-panel");
    if (!panel) return;
    panel.hidden = true;
    $("#hfd-guidance-help").setAttribute("aria-expanded", "false");
    storageSet(pageStorageKey(), "seen");
    finishWalkthrough();
  }

  function isVisible(element) {
    return Boolean(element && !element.hidden && !element.closest("[hidden]") && element.getClientRects().length);
  }

  function updateTourControls() {
    const button = $("#hfd-guidance-walkthrough");
    if (!button) return;
    if (state.targetIndex < 0) {
      button.textContent = state.language === "ar" ? "أرني كيف" : "Show me how";
      return;
    }
    const lastTarget = state.targetIndex >= state.targetList.length - 1;
    button.textContent = state.language === "ar"
      ? (lastTarget ? "إنهاء الجولة" : "التالي")
      : (lastTarget ? "Finish tour" : "Next");
  }

  function startWalkthrough() {
    const status = $("#hfd-guidance-walkthrough-status");
    state.targetList = interactiveControls().filter(element => isVisible(element) && element.closest("main")).slice(0, 4);
    if (!state.targetList.length) {
      status.textContent = state.language === "ar"
        ? "افتح أو أنشئ عنصرًا في الصفحة لبدء الجولة."
        : "Open or create an item on this page to begin the walkthrough.";
      return;
    }
    state.targetIndex = 0;
    openPanel();
    showTourTarget();
  }

  function showTourTarget() {
    const element = state.targetList[state.targetIndex];
    if (!element || !isVisible(element)) {
      nextTourTarget();
      return;
    }
    element.scrollIntoView?.({ behavior: "smooth", block: "center" });
    element.classList.add("hfd-guidance-target");
    const index = state.targetIndex + 1;
    const total = state.targetList.length;
    $("#hfd-guidance-walkthrough-status").textContent = state.language === "ar"
      ? `الخطوة ${index} من ${total}: ${controlTip(element, state.language)}`
      : `Step ${index} of ${total}: ${controlTip(element, state.language)}`;
    updateTourControls();
  }

  function nextTourTarget() {
    const previous = state.targetList[state.targetIndex];
    previous?.classList.remove("hfd-guidance-target");
    state.targetIndex += 1;
    if (state.targetIndex >= state.targetList.length) {
      finishWalkthrough();
      $("#hfd-guidance-walkthrough-status").textContent = state.language === "ar" ? "انتهت الجولة." : "Walkthrough finished.";
      return;
    }
    showTourTarget();
  }

  function finishWalkthrough() {
    for (const target of state.targetList) target.classList.remove("hfd-guidance-target");
    state.targetList = [];
    state.targetIndex = -1;
    updateTourControls();
  }

  async function resolveStorageScope() {
    const auth = window.HFD_SUPABASE?.auth;
    if (typeof auth?.getSession !== "function") return "device";
    try {
      const { data, error } = await auth.getSession();
      if (error) {
        console.warn("HFD guidance could not identify the signed-in customer; using device-local preferences.");
        return "device";
      }
      const userId = data?.session?.user?.id;
      return userId ? `customer:${userId}` : "device";
    } catch {
      console.warn("HFD guidance could not identify the signed-in customer; using device-local preferences.");
      return "device";
    }
  }

  async function init() {
    // Redirect stubs are not customer-facing pages; load the script without
    // replacing their redirect behaviour with a guidance panel.
    if (document.querySelector('meta[http-equiv="refresh" i]')) return;
    state.pageKey = filePageKey();
    state.pageGuide = getPageGuide();
    state.storageScope = await resolveStorageScope();
    state.language = currentLanguage();
    createWidget();
    window.dispatchEvent(new CustomEvent("hfd:guidance-ready", { detail: { language: state.language } }));
    if (storageGet(pageStorageKey()) !== "seen") openPanel();
  }

  window.HFD_GUIDANCE = {
    getLanguage: () => state.language,
    isLanguageSelected: () => ["ar", "en"].includes(storageGet(`hfd.guidance.language.v1:${state.storageScope}`)),
    open: openPanel
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => init(), { once: true });
  else init();
})();

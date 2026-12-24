HFD HOME FURNITURE DESIGNS — EDITABLE WEBSITE
================================================

START HERE
----------
1. Open the "bloxic" folder in Visual Studio Code.
2. Install the "Live Server" extension in VS Code (if you do not already have it).
3. Right-click index.html and choose "Open with Live Server".
4. Edit the page files and save. Live Server refreshes the browser.

HTML-FIRST STRUCTURE
--------------------
Each page's visible content is now written in its own HTML file. Open the page
you want to change and edit its headings, paragraphs, links, buttons, images,
and sections directly.

Main pages:
- index.html             Home page
- seating.html       Living room collection
- bedroom.html           Bedroom collection
- tv-unit.html           TV Unit collection
- mirror.html            Mirror collection
- table.html            Table collection
- side-boards.html          Side Boards collection
- decoration.html             Decoration collection
- shop.html              All products
- product.html           Product details (selected by ?id=...)
- cart.html              Shopping bag
- checkout.html          Demo checkout
- about.html             About HFD
- blog.html              Journal landing page
- blog-detail.html       Journal article
- contact.html            Contact form
- register.html           Demo account form
- not-found.html          404 page

LEGACY PAGE NAMES
-----------------
Older entry points are retained as small redirects for compatibility:
index-2.html, index-3.html, index-original.html, shop-original.html,
shop-detail.html, shop-detail-original.html and cart-original.html.

WHERE TO EDIT
-------------
- Page text and page layout: edit the matching .html file.
- Header/navigation and footer: each page contains its own editable copy.
  This is intentional so you can customize a page without learning a template
  or include system. If you change navigation globally, repeat the change in
  the other page files.
- Product catalogue: assets/js/products.js. Edit product names, descriptions,
  prices, categories, image URLs, colours and sizes there. Each product has an "images" array of exactly five URLs: the main image followed by four gallery images.
- Main website styling: assets/css/store.css.
- Website behaviour: assets/js/store.js. It handles the mobile menu, product
  options, sorting, shopping bag, and demo form confirmations. It does not
  generate whole pages.
- Images: images/. Replace general website images in their existing folders. Product photos have a dedicated easy-replacement folder: images/products/. See images/products/README-REPLACE-PHOTOS.txt for exact filenames. You can replace product photos by overwriting those JPG files; no HTML, CSS, or JavaScript editing is needed.

PRODUCT DATA
------------
Products are stored in assets/js/products.js as a JavaScript array named
HFD_PRODUCTS. Keep the object field names and punctuation valid. Product IDs
must be unique. Product category values should match the page slugs:
bedroom, living-room, dining-room, lighting, accessories, tv-units, or mirrors.

IMPORTANT FUNCTIONAL NOTES
--------------------------
- The shopping bag is stored in this browser's localStorage. It is a front-end
  demo and is not shared between browsers or devices.
- Checkout, contact, newsletter and registration forms show demo confirmations.
  They do NOT send messages, process payments, create accounts, or submit
  orders to a server.
- Product and category content is editable in HTML, while the catalogue
  details are centralized in assets/js/products.js for consistency.
- Product cards and galleries first look for local photos in images/products/. Until you add your own files, the original online photos remain as automatic fallbacks. This lets you replace photos gradually without broken images.
- The old template assets in css/, js/, and fonts/ are retained as an archive;
  the redesigned storefront uses assets/css/store.css and assets/js/store.js.

SUGGESTED EDITING WORKFLOW
--------------------------
1. Make a copy before large changes.
2. Edit one page at a time.
3. Preview with Live Server.
4. Check both desktop and mobile widths.
5. Test product options, add-to-bag, quantity changes, and checkout demo.

This package is a static front-end website. A production store still needs a
secure backend, order management, customer data storage and a payment provider.


PAYMENT NOTE: Checkout collects delivery/contact details and displays Visa as the chosen payment method. Live Visa charging requires a payment gateway and secure server-side integration. This static HTML demo does not process card payments and must not collect card numbers/CVV.


CATEGORY AND PRODUCT NAVIGATION
-------------------------------
Each main navigation category has its own HTML collection page. Dropdown
subcategory links use ?subcategory=... and automatically filter the products
shown on that collection page. Product cards open product.html?id=PRODUCT_ID;
each ID loads its own product details, gallery, options and related products.
Edit category and subcategory assignments in assets/js/products.js.
The category pages and Shop All collection are rendered from this one catalogue,
so a product is not duplicated into unrelated category pages.


HFD CATEGORY COUNTS (current catalogue)
---------------------------------------
Bedroom: 12 products
Living Room: 15 products
Dining Room: 10 products
Lighting: 8 products
Accessories: 12 products
TV Units: 8 products
Mirrors: 6 products

Product images live in images/products/ and use PRODUCT-ID-1.svg through PRODUCT-ID-5.svg. Replace each SVG with your own JPG/PNG and update the image paths in assets/js/products.js if you change extensions. Remote fallback image URLs are retained in the catalogue. The original archive contains image placeholders rather than actual product photographs; external image downloads could not be fetched in this offline build environment.


CATEGORY PAGE ROUTING
---------------------
The seven active collections are bedroom.html, living-room.html, dining-room.html, lighting.html, accessories.html, tv-units.html and mirrors.html. The homepage, shop-all page, collection pages, related-product lists, cart and product detail view all read the same assets/js/products.js catalogue. Product detail links use product.html?id=UNIQUE_PRODUCT_ID. Older collection filenames redirect to their replacement pages.


CATEGORY PAGE ROUTING
---------------------
The seven active collections are bedroom.html, living-room.html, dining-room.html, lighting.html, accessories.html, tv-units.html and mirrors.html. The homepage, shop-all page, collection pages, related-product lists, cart and product detail view all read the same assets/js/products.js catalogue. Product detail links use product.html?id=UNIQUE_PRODUCT_ID. Older collection filenames redirect to their replacement pages.


LATEST REQUESTED STORE FEATURES
-------------------------------
- Home "Shop by Category" now links to five dedicated pages: Bedroom,
  Children Bedrooms, Living Room, Dining Room and Outdoor.
- Product cards on collection pages open the shared product detail page
  (product.html?id=PRODUCT_ID), preserving one central product record.
- The collection filter sidebar and sort toolbar stay visible while scrolling.
- A floating HFD chat panel is included on storefront pages. To connect AI,
  set window.HFD_CHAT_CONFIG.endpoint in assets/js/store.js to your secure
  server endpoint. The endpoint accepts POST JSON { "message": "..." } and
  should return JSON with a "reply" or "answer" field. Keep provider API keys
  on your server; do not put secrets in browser JavaScript.
- Login, registration and My Account are browser-only demo features. The
  demo account is stored in localStorage and is NOT secure authentication.
  Use a secure backend before accepting real customer credentials.
- Product hearts save items in browser localStorage. Open wishlist.html to
  view saved products.
- Product detail calls to action now say "Add to Cart".
- The current product catalogue has no records assigned to "children-bedrooms"
  or "outdoor", so those new collection pages will initially show no products.
  Add products with category values "children-bedrooms" or "outdoor" in
  assets/js/products.js to populate them. Existing products remain assigned
  to their original main collections.


LATEST DESIGN UPDATES
---------------------
- Search: a magnifying-glass control is included in every shared navigation.
  Search behaviour and styling are in assets/js/store.js and assets/css/store.css.
- Account registration includes a phone number field. The demo stores the phone
  with the browser-local account; production authentication needs a secure backend.
- The home hero cycles through the available home, story, living-room and dining-room
  imagery. Change the image paths and timing in the @keyframes hfdHeroSlides rule
  in assets/css/store.css.
- Collection sidebars use the five Shop by category links on every collection page.
- Typography uses Cormorant Garamond for editorial headings, Manrope for navigation
  and interface elements, and DM Sans for comfortable body copy.

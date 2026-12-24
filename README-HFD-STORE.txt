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
- Images: images/. Replace image files or update their paths in the HTML or
  product catalogue.

PRODUCT DATA
------------
Products are stored in assets/js/products.js as a JavaScript array named
HFD_PRODUCTS. Keep the object field names and punctuation valid. Product IDs
must be unique. Product category values should match the page slugs:
seating, bedroom, table, side-boards, decoration, tv-unit, or mirror.

IMPORTANT FUNCTIONAL NOTES
--------------------------
- The shopping bag is stored in this browser's localStorage. It is a front-end
  demo and is not shared between browsers or devices.
- Checkout, contact, newsletter and registration forms show demo confirmations.
  They do NOT send messages, process payments, create accounts, or submit
  orders to a server.
- Product and category content is editable in HTML, while the catalogue
  details are centralized in assets/js/products.js for consistency.
- Product photography includes remote Unsplash URLs and requires internet
  access. Replace these with your own HFD image paths when available.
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


NAVIGATION DROPDOWNS (LATEST UPDATE)
-----------------------------------
Desktop dropdowns are styled in assets/css/store.css. Navigation markup is in each HTML page inside .nav and .mobile-nav.

Dropdown items currently link to their parent collection page with a subcategory query parameter. The collection heading and breadcrumb update to the selected subcategory. To add or rename an item, edit the corresponding links in the .nav and .mobile-nav blocks and update the names map in the small inline script on that collection page.

Seating: Poufs, Sofa, Arm Chair, Dining Chair, Ottomans, Bench
Bedroom: Bed, Nightstand
Table: Console, Side Table, Coffee Table, Dining
Decoration: Table Lamp, Vases & Pots


EASY PRODUCT PHOTO REPLACEMENT
------------------------------
Open images/products/ and read README-REPLACE-PHOTOS.txt. Replace photos by
overwriting the matching product-ID-1.jpg through product-ID-5.jpg files.
No code editing is required. Original photos remain as automatic fallbacks
until you add your own images.


CATEGORY AND PRODUCT NAVIGATION
-------------------------------
Each main navigation category has its own HTML collection page. Dropdown
subcategory links use ?subcategory=... and automatically filter the products
shown on that collection page. Product cards open product.html?id=PRODUCT_ID;
each ID loads its own product details, gallery, options and related products.
Edit category and subcategory assignments in assets/js/products.js.
The category pages and Shop All collection are rendered from this one catalogue,
so a product is not duplicated into unrelated category pages.

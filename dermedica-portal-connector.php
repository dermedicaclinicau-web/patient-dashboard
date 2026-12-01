<?php
/**
 * Plugin Name: Dermedica Portal Connector
 * Description: Lets the Dermedica staff portal read and update pages and blog posts (titles, SEO, status, redirects) with signed requests. No passwords are shared.
 * Version: 1.1.0
 * Author: Dermedica
 */
if (!defined('ABSPATH')) exit;

define('DPC_NS', 'dermedica-portal/v1');

function dpc_key() {
  $k = get_option('dpc_secret');
  if (!$k) { $k = wp_generate_password(64, false, false); update_option('dpc_secret', $k, false); }
  return $k;
}

/* ---------- Settings → Dermedica Portal ---------- */

add_action('admin_menu', function () {
  add_options_page('Dermedica Portal', 'Dermedica Portal', 'manage_options', 'dermedica-portal', 'dpc_settings_page');
});

function dpc_settings_page() {
  if (!current_user_can('manage_options')) return;
  if (isset($_POST['dpc_save']) && check_admin_referer('dpc_save')) {
    update_option('dpc_user', absint($_POST['dpc_user'] ?? 0), false);
    if (!empty($_POST['dpc_new_key'])) update_option('dpc_secret', wp_generate_password(64, false, false), false);
    echo '<div class="updated"><p>Saved.</p></div>';
  }
  $uid = (int) get_option('dpc_user');
  $users = get_users(['role__in' => ['administrator', 'editor'], 'orderby' => 'display_name']);
  ?>
  <div class="wrap">
    <h1>Dermedica Portal</h1>
    <p>Lets the staff portal manage pages and blog posts. Every request is signed with the key below.</p>
    <form method="post">
      <?php wp_nonce_field('dpc_save'); ?>
      <table class="form-table">
        <tr><th>Portal key</th><td>
          <input type="text" readonly class="large-text code" value="<?php echo esc_attr(dpc_key()); ?>" onclick="this.select()">
          <p class="description">Copy this into Apps Script → Project Settings → Script Properties as <code>WP_PORTAL_KEY</code>. Keep it private.</p>
          <label><input type="checkbox" name="dpc_new_key" value="1"> Make a new key (the old one stops working straight away)</label>
        </td></tr>
        <tr><th>Changes are made as</th><td>
          <select name="dpc_user"><option value="0">Choose…</option>
          <?php foreach ($users as $u) printf('<option value="%d"%s>%s (%s)</option>', $u->ID, selected($uid, $u->ID, false),
            esc_html($u->display_name), esc_html(implode(', ', $u->roles))); ?>
          </select>
          <p class="description">Revisions and history show this user. An Editor is enough.</p>
        </td></tr>
        <tr><th>Found on this site</th><td><?php
          echo 'Yoast SEO: ' . (defined('WPSEO_VERSION') ? 'on' : 'off') . '<br>';
          echo 'All in One SEO: ' . (function_exists('aioseo') ? 'on' : 'off') . '<br>';
          echo 'Elementor: ' . (defined('ELEMENTOR_VERSION') ? 'on' : 'off') . '<br>';
          echo 'Redirection: ' . (class_exists('Red_Item') ? 'on' : 'off');
        ?></td></tr>
      </table>
      <p><button class="button button-primary" name="dpc_save" value="1">Save</button></p>
    </form>
  </div>
  <?php
}

/* ---------- Checking each request ---------- */

function dpc_auth(WP_REST_Request $req) {
  $t = (string) $req->get_header('x-dpc-time');
  $sig = (string) $req->get_header('x-dpc-sig');
  if (!$t || !$sig || !ctype_digit($t) || abs(time() - (int) $t) > 300) {
    return new WP_Error('dpc_auth', 'The request has no signature, or the clocks differ by more than 5 minutes.', ['status' => 401]);
  }
  $path = '/' . trim($req->get_route(), '/');
  $want = hash_hmac('sha256', $t . "\n" . strtoupper($req->get_method()) . "\n" . $path . "\n" . hash('sha256', $req->get_body()), dpc_key());
  if (!hash_equals($want, $sig)) return new WP_Error('dpc_auth', 'The signature is wrong. Check WP_PORTAL_KEY.', ['status' => 401]);
  if ($req->get_method() !== 'GET') {   // a change can't be sent twice
    $seen = 'dpc_' . substr($sig, 0, 40);
    if (get_transient($seen)) return new WP_Error('dpc_auth', 'This request was already used.', ['status' => 401]);
    set_transient($seen, 1, 600);
  }
  $uid = (int) get_option('dpc_user');
  if (!$uid || !get_userdata($uid)) return new WP_Error('dpc_user', 'Choose the user in Settings → Dermedica Portal.', ['status' => 403]);
  wp_set_current_user($uid);
  return true;
}

add_action('rest_api_init', function () {
  $r = function ($route, $method, $cb) {
    register_rest_route(DPC_NS, $route, ['methods' => $method, 'callback' => $cb, 'permission_callback' => 'dpc_auth']);
  };
  $r('/ping', 'GET', 'dpc_ping');
  $r('/items', 'GET', 'dpc_items');
  $r('/items', 'POST', 'dpc_create');
  $r('/item/(?P<id>\d+)', 'GET', 'dpc_get');
  $r('/item/(?P<id>\d+)', 'POST', 'dpc_save');
  $r('/item/(?P<id>\d+)/trash', 'POST', 'dpc_trash');
  $r('/item/(?P<id>\d+)/restore', 'POST', 'dpc_restore');
  $r('/terms', 'GET', 'dpc_terms');
  $r('/media', 'POST', 'dpc_media');
  $r('/layout/(?P<id>\d+)', 'GET', 'dpc_layout');
  $r('/menus', 'GET', 'dpc_menus');
  $r('/item/(?P<id>\d+)/menu', 'POST', 'dpc_menu_add');
  $r('/item/(?P<id>\d+)/preview', 'POST', 'dpc_preview_link');
});

/* ---------- SEO fields: Yoast and All in One SEO ---------- */

function dpc_aioseo_post($id) {
  if (!function_exists('aioseo') || !class_exists('\\AIOSEO\\Plugin\\Common\\Models\\Post')) return null;
  try { return \AIOSEO\Plugin\Common\Models\Post::getPost($id); } catch (\Throwable $e) { return null; }
}
function dpc_kp($p) {
  $k = $p && isset($p->keyphrases) ? $p->keyphrases : null;
  if (is_string($k)) $k = json_decode($k, true);
  elseif (is_object($k)) $k = json_decode(wp_json_encode($k), true);
  return is_array($k) ? $k : [];
}

function dpc_plain($s) {
  return html_entity_decode((string) $s, ENT_QUOTES | ENT_HTML5, 'UTF-8');
}

function dpc_seo_get($id) {
  $o = ['yoast' => null, 'aioseo' => null, 'live' => null];
  if (defined('WPSEO_VERSION')) {
    $o['yoast'] = [
      'title' => dpc_plain(get_post_meta($id, '_yoast_wpseo_title', true)),
      'description' => dpc_plain(get_post_meta($id, '_yoast_wpseo_metadesc', true)),
      'focus' => dpc_plain(get_post_meta($id, '_yoast_wpseo_focuskw', true)),
      'noindex' => get_post_meta($id, '_yoast_wpseo_meta-robots-noindex', true) === '1',
    ];
  }
  $a = dpc_aioseo_post($id);
  if ($a) {
    $k = dpc_kp($a);
    $o['aioseo'] = [
      'title' => dpc_plain($a->title ?? ''), 'description' => dpc_plain($a->description ?? ''),
      'focus' => isset($k['focus']['keyphrase']) ? dpc_plain($k['focus']['keyphrase']) : '',
      'noindex' => empty($a->robots_default) && !empty($a->robots_noindex),
    ];
    // What Google gets: the saved title, or All in One SEO's default when it's blank
    try {
      $p = get_post($id);
      $o['live'] = [
        'title' => dpc_plain(aioseo()->meta->title->getPostTitle($p)),
        'description' => dpc_plain(aioseo()->meta->description->getPostDescription($p)),
      ];
    } catch (\Throwable $e) { $o['live'] = null; }
  }
  return $o;
}

function dpc_seo_set($id, $s) {
  $has = function ($k) use ($s) { return array_key_exists($k, $s); };
  $txt = function ($k) use ($s) { return sanitize_text_field((string) $s[$k]); };
  if (defined('WPSEO_VERSION')) {
    if ($has('title')) update_post_meta($id, '_yoast_wpseo_title', $txt('title'));
    if ($has('description')) update_post_meta($id, '_yoast_wpseo_metadesc', $txt('description'));
    if ($has('focus')) update_post_meta($id, '_yoast_wpseo_focuskw', $txt('focus'));
    if ($has('noindex')) {
      if ($s['noindex']) update_post_meta($id, '_yoast_wpseo_meta-robots-noindex', '1');
      else delete_post_meta($id, '_yoast_wpseo_meta-robots-noindex');
    }
  }
  $a = dpc_aioseo_post($id);
  if ($a) {
    try {
      $a->post_id = $id;
      if ($has('title')) $a->title = $txt('title');
      if ($has('description')) $a->description = $txt('description');
      if ($has('focus')) {
        $k = dpc_kp($a);
        $k['focus'] = array_merge(isset($k['focus']) && is_array($k['focus']) ? $k['focus'] : [], ['keyphrase' => $txt('focus')]);
        if (!isset($k['additional'])) $k['additional'] = [];
        $a->keyphrases = wp_json_encode($k);
      }
      if ($has('noindex')) { $a->robots_default = $s['noindex'] ? 0 : 1; $a->robots_noindex = $s['noindex'] ? 1 : 0; }
      $a->save();
    } catch (\Throwable $e) { error_log('Dermedica Portal: All in One SEO not saved for ' . $id . ': ' . $e->getMessage()); }
  }
}

/* ---------- Pages and posts ---------- */

function dpc_out($p, $full = false) {
  $id = $p->ID;
  $link = get_permalink($id);
  $o = [
    'id' => $id, 'type' => $p->post_type, 'title' => $p->post_title, 'slug' => $p->post_name, 'status' => $p->post_status,
    'date' => $p->post_date, 'modified' => $p->post_modified, 'link' => $link, 'path' => wp_make_link_relative($link),
    'author' => get_the_author_meta('display_name', $p->post_author),
    'elementor' => get_post_meta($id, '_elementor_edit_mode', true) === 'builder',
    'featured' => (string) get_the_post_thumbnail_url($id, 'medium'), 'featuredId' => (int) get_post_thumbnail_id($id),
    'seo' => dpc_seo_get($id),
    'editUrl' => admin_url('post.php?post=' . $id . '&action=edit'),
  ];
  if ($o['elementor']) $o['elementorUrl'] = admin_url('post.php?post=' . $id . '&action=elementor');
  if ($full) {
    $o['excerpt'] = $p->post_excerpt;
    // Elementor pages: the text block the portal made (null when there isn't one)
    $o['content'] = $o['elementor'] ? dpc_content_get($id) : $p->post_content;
    $o['portalBlock'] = $o['elementor'] && $o['content'] !== null;
    if ($p->post_type === 'post') {
      $o['categories'] = wp_get_post_categories($id);
      $o['tags'] = wp_get_post_tags($id, ['fields' => 'names']);
    }
  }
  return $o;
}

function dpc_ping() {
  $u = wp_get_current_user();
  return ['ok' => true, 'site' => get_bloginfo('name'), 'wp' => get_bloginfo('version'), 'user' => $u->display_name,
    'yoast' => defined('WPSEO_VERSION'), 'aioseo' => function_exists('aioseo'), 'elementor' => defined('ELEMENTOR_VERSION'),
    'redirection' => class_exists('Red_Item'), 'time' => time()];
}

function dpc_items(WP_REST_Request $r) {
  $type = in_array($r['type'], ['page', 'post'], true) ? $r['type'] : ['page', 'post'];
  $status = $r['status'] === 'trash' ? ['trash'] : ['publish', 'draft', 'pending', 'private', 'future'];
  $q = new WP_Query(['post_type' => $type, 'post_status' => $status, 'posts_per_page' => 800, 'orderby' => 'modified',
    'order' => 'DESC', 'no_found_rows' => true, 's' => sanitize_text_field((string) $r['search'])]);
  return ['ok' => true, 'items' => array_map('dpc_out', $q->posts)];
}

function dpc_post_or_error($id) {
  $p = get_post($id);
  if (!$p || !in_array($p->post_type, ['page', 'post'], true)) return new WP_Error('dpc_nf', 'Not found.', ['status' => 404]);
  if (!current_user_can('edit_post', $id)) return new WP_Error('dpc_cap', 'The portal user cannot edit this.', ['status' => 403]);
  return $p;
}

function dpc_get(WP_REST_Request $r) {
  $p = dpc_post_or_error((int) $r['id']);
  return is_wp_error($p) ? $p : ['ok' => true, 'item' => dpc_out($p, true)];
}

function dpc_save(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  $b = (array) $r->get_json_params();
  $before = dpc_out($p, true);
  $u = ['ID' => $id];
  if (isset($b['title'])) $u['post_title'] = sanitize_text_field($b['title']);
  if (isset($b['slug'])) $u['post_name'] = sanitize_title($b['slug']);
  if (isset($b['excerpt'])) $u['post_excerpt'] = sanitize_textarea_field($b['excerpt']);
  if (isset($b['content'])) {
    $html = wp_kses_post($b['content']);
    // Elementor pages: only the portal's own text block changes
    if ($before['elementor'] && !dpc_content_set($id, $html)) {
      return new WP_Error('dpc_elementor', 'This page is built with Elementor. Edit its content in Elementor.', ['status' => 409]);
    }
    $u['post_content'] = $html;
  }
  if (isset($b['status'])) {
    $st = (string) $b['status'];
    if (!in_array($st, ['publish', 'draft', 'pending', 'private', 'future'], true)) return new WP_Error('dpc_bad', 'Unknown status.', ['status' => 400]);
    $u['post_status'] = $st;
    if ($st === 'future' && !empty($b['date'])) {
      $u['post_date'] = sanitize_text_field($b['date']);
      $u['post_date_gmt'] = get_gmt_from_date($u['post_date']);
      $u['edit_date'] = true;
    }
  }
  if ($p->post_type === 'post') {
    if (isset($b['categories'])) $u['post_category'] = array_map('absint', (array) $b['categories']);
    if (isset($b['tags'])) $u['tags_input'] = array_map('sanitize_text_field', (array) $b['tags']);
  }
  if (isset($b['seo'])) dpc_seo_set($id, (array) $b['seo']);
  $res = wp_update_post(wp_slash($u), true);   // always run: it also refreshes Yoast's copy of the SEO fields
  if (is_wp_error($res)) return $res;
  if (isset($b['featured'])) { $f = absint($b['featured']); if ($f) set_post_thumbnail($id, $f); else delete_post_thumbnail($id); }
  clean_post_cache($id);
  $after = dpc_out(get_post($id), true);
  $redirect = null;
  if (!empty($b['redirectOld']) && $before['status'] === 'publish' && $before['path'] !== $after['path']) {
    $redirect = dpc_redirect($before['path'], $after['path']);
  }
  return ['ok' => true, 'before' => $before, 'item' => $after, 'redirect' => $redirect];
}

// A new page or post, as a draft. Pages can sit under a parent page, and can copy an Elementor page's design (layout).
function dpc_create(WP_REST_Request $r) {
  $b = (array) $r->get_json_params();
  $type = ($b['type'] ?? 'post') === 'page' ? 'page' : 'post';
  $st = in_array($b['status'] ?? 'draft', ['draft', 'pending'], true) ? $b['status'] : 'draft';
  $parent = $type === 'page' ? absint($b['parent'] ?? 0) : 0;
  if ($parent && get_post_type($parent) !== 'page') return new WP_Error('dpc_bad', 'The parent page was not found.', ['status' => 400]);
  $title = sanitize_text_field($b['title'] ?? 'Untitled');
  $html = wp_kses_post($b['content'] ?? '');
  $id = wp_insert_post(wp_slash([
    'post_type' => $type, 'post_status' => $st, 'post_title' => $title,
    'post_name' => sanitize_title($b['slug'] ?? ''), 'post_content' => $html,
    'post_excerpt' => sanitize_textarea_field($b['excerpt'] ?? ''), 'post_parent' => $parent,
  ]), true);
  if (is_wp_error($id)) return $id;
  if ($type === 'page' && !empty($b['layout'])) {
    $done = dpc_layout_copy($id, (array) $b['layout'], $html, $title);
    if (is_wp_error($done)) { wp_delete_post($id, true); return $done; }
  }
  if (!empty($b['seo'])) { dpc_seo_set($id, (array) $b['seo']); wp_update_post(['ID' => $id]); }
  return ['ok' => true, 'item' => dpc_out(get_post($id), true)];
}

function dpc_trash(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  $b = (array) $r->get_json_params();
  $before = dpc_out($p);
  if (!wp_trash_post($id)) return new WP_Error('dpc_trash', 'It could not be moved to the bin.', ['status' => 500]);
  $redirect = !empty($b['redirectTo']) ? dpc_redirect($before['path'], (string) $b['redirectTo']) : null;
  return ['ok' => true, 'before' => $before, 'redirect' => $redirect];
}

function dpc_restore(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = get_post($id);
  if (!$p || $p->post_status !== 'trash') return new WP_Error('dpc_nf', 'It is not in the bin.', ['status' => 404]);
  if (!current_user_can('delete_post', $id)) return new WP_Error('dpc_cap', 'The portal user cannot restore this.', ['status' => 403]);
  wp_untrash_post($id);   // comes back as a draft
  return ['ok' => true, 'item' => dpc_out(get_post($id), true)];
}

function dpc_terms() {
  return ['ok' => true, 'categories' => array_map(function ($t) { return ['id' => $t->term_id, 'name' => $t->name]; },
    get_categories(['hide_empty' => false]))];
}

/* ---------- + New WebContent: copying a page's design ---------- */

// The top-level sections of an Elementor page (heading, first words, what's in it), to choose which to copy
function dpc_layout(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  if (get_post_meta($id, '_elementor_edit_mode', true) !== 'builder') return ['ok' => true, 'elementor' => false, 'sections' => []];
  $data = json_decode((string) get_post_meta($id, '_elementor_data', true), true);
  $out = [];
  foreach ((array) $data as $i => $sec) {
    $heads = []; $texts = []; $kinds = [];
    dpc_layout_scan($sec, $heads, $texts, $kinds);
    $out[] = ['i' => (int) $i, 'heading' => $heads[0] ?? '', 'text' => mb_substr(trim(implode(' ', $texts)), 0, 160),
      'widgets' => array_slice(array_values(array_unique($kinds)), 0, 6),
      'shared' => in_array('global', $kinds, true) || in_array('template', $kinds, true)];
  }
  return ['ok' => true, 'elementor' => true, 'sections' => $out];
}

function dpc_layout_scan($el, &$heads, &$texts, &$kinds) {
  if (!is_array($el)) return;
  if (($el['elType'] ?? '') === 'widget') {
    $type = (string) ($el['widgetType'] ?? '');
    $kinds[] = $type;
    $s = is_array($el['settings'] ?? null) ? $el['settings'] : [];
    if ($type === 'heading' && !empty($s['title'])) $heads[] = trim(wp_strip_all_tags((string) $s['title']));
    foreach (['editor', 'description_text', 'text', 'title_text'] as $k) {
      if (!empty($s[$k]) && is_string($s[$k])) $texts[] = trim(wp_strip_all_tags($s[$k]));
    }
  }
  foreach ((array) ($el['elements'] ?? []) as $c) dpc_layout_scan($c, $heads, $texts, $kinds);
}

// The new page gets the chosen sections, in order, with its own content as one text block at position "at"
function dpc_layout_copy($id, $L, $html, $title) {
  $from = absint($L['from'] ?? 0);
  if (!$from || get_post_meta($from, '_elementor_edit_mode', true) !== 'builder') {
    return new WP_Error('dpc_bad', 'That page is not built with Elementor.', ['status' => 400]);
  }
  $data = json_decode((string) get_post_meta($from, '_elementor_data', true), true);
  if (!is_array($data) || !$data) return new WP_Error('dpc_bad', "That page's design could not be read.", ['status' => 400]);
  $keep = array_values(array_filter(array_map('intval', (array) ($L['keep'] ?? [])), function ($i) use ($data) { return $i >= 0 && $i < count($data); }));
  $at = max(0, min(count($keep), (int) ($L['at'] ?? count($keep))));
  $out = [];
  foreach ($keep as $i) $out[] = dpc_new_ids($data[$i]);
  array_splice($out, $at, 0, [dpc_content_block($html, ($data[0]['elType'] ?? '') === 'container')]);
  if (!empty($L['heading']) && $title !== '') dpc_set_heading($out, $title);
  update_post_meta($id, '_elementor_data', wp_slash(wp_json_encode($out)));
  update_post_meta($id, '_elementor_edit_mode', 'builder');
  foreach (['_elementor_template_type', '_elementor_version', '_elementor_pro_version', '_wp_page_template', '_elementor_page_settings'] as $k) {
    $v = get_post_meta($from, $k, true);
    if ($v !== '' && $v !== null) update_post_meta($id, $k, wp_slash($v));
  }
  return true;
}

// Copied elements get their own ids, so the new page's styles don't mix with the original's
function dpc_new_ids($el) {
  if (!is_array($el)) return $el;
  if (isset($el['id'])) $el['id'] = substr(md5(uniqid('', true)), 0, 7);
  if (!empty($el['elements']) && is_array($el['elements'])) $el['elements'] = array_map('dpc_new_ids', $el['elements']);
  return $el;
}

// The portal's text block (class "dpc-content"), in a container or a section, matching the copied page
function dpc_content_block($html, $container) {
  $nid = function () { return substr(md5(uniqid('', true)), 0, 7); };
  $w = ['id' => $nid(), 'elType' => 'widget', 'widgetType' => 'text-editor', 'isInner' => false, 'elements' => [],
    'settings' => ['editor' => $html, '_css_classes' => 'dpc-content']];
  if ($container) return ['id' => $nid(), 'elType' => 'container', 'isInner' => false, 'settings' => ['content_width' => 'boxed'], 'elements' => [$w]];
  return ['id' => $nid(), 'elType' => 'section', 'isInner' => false, 'settings' => [], 'elements' => [
    ['id' => $nid(), 'elType' => 'column', 'isInner' => false, 'settings' => ['_column_size' => 100], 'elements' => [$w]]]];
}

// The first main heading (H1 heading widget) becomes the new page's title
function dpc_set_heading(&$els, $title) {
  foreach ($els as &$el) {
    if (!is_array($el)) continue;
    if (($el['widgetType'] ?? '') === 'heading' && strtolower((string) ($el['settings']['header_size'] ?? '')) === 'h1') {
      $el['settings']['title'] = esc_html($title);
      return true;
    }
    if (!empty($el['elements']) && is_array($el['elements']) && dpc_set_heading($el['elements'], $title)) return true;
  }
  unset($el);
  return false;
}

// Where the portal's text block sits in a page's Elementor data, or null
function dpc_content_find($data, $path = []) {
  foreach ((array) $data as $k => $el) {
    if (!is_array($el)) continue;
    $p = array_merge($path, [$k]);
    if (($el['widgetType'] ?? '') === 'text-editor' && strpos(' ' . ($el['settings']['_css_classes'] ?? '') . ' ', ' dpc-content ') !== false) return $p;
    if (!empty($el['elements'])) {
      $hit = dpc_content_find($el['elements'], array_merge($p, ['elements']));
      if ($hit) return $hit;
    }
  }
  return null;
}

function dpc_content_get($id) {
  $data = json_decode((string) get_post_meta($id, '_elementor_data', true), true);
  $p = is_array($data) ? dpc_content_find($data) : null;
  if (!$p) return null;
  $el = $data;
  foreach ($p as $k) $el = $el[$k];
  return (string) ($el['settings']['editor'] ?? '');
}

function dpc_content_set($id, $html) {
  $data = json_decode((string) get_post_meta($id, '_elementor_data', true), true);
  $p = is_array($data) ? dpc_content_find($data) : null;
  if (!$p) return false;
  $ref = &$data;
  foreach ($p as $k) $ref = &$ref[$k];
  $ref['settings']['editor'] = $html;
  unset($ref);
  update_post_meta($id, '_elementor_data', wp_slash(wp_json_encode($data)));
  delete_post_meta($id, '_elementor_element_cache');
  return true;
}

/* ---------- + New WebContent: menus ---------- */

function dpc_menus() {
  $locs = get_nav_menu_locations();
  $out = [];
  foreach (wp_get_nav_menus() as $m) {
    $items = wp_get_nav_menu_items($m->term_id) ?: [];
    $out[] = ['id' => (int) $m->term_id, 'name' => $m->name,
      'locations' => array_keys(array_filter($locs, function ($t) use ($m) { return (int) $t === (int) $m->term_id; })),
      'items' => array_map(function ($it) {
        return ['id' => (int) $it->ID, 'title' => $it->title, 'parent' => (int) $it->menu_item_parent, 'object' => (int) $it->object_id];
      }, array_slice($items, 0, 200))];
  }
  return ['ok' => true, 'menus' => $out];
}

// Adds the page to a menu (under another item), or takes it out again (remove: the menu item's id)
function dpc_menu_add(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  if (!current_user_can('edit_theme_options')) {
    return new WP_Error('dpc_cap', 'The portal user cannot change menus. Choose an Administrator in Settings → Dermedica Portal.', ['status' => 403]);
  }
  $b = (array) $r->get_json_params();
  $rm = absint($b['remove'] ?? 0);
  if ($rm) {
    $it = get_post($rm);
    if (!$it || $it->post_type !== 'nav_menu_item' || (int) get_post_meta($rm, '_menu_item_object_id', true) !== $id) {
      return new WP_Error('dpc_bad', 'That menu item was not found.', ['status' => 400]);
    }
    wp_delete_post($rm, true);
    return ['ok' => true, 'removed' => true];
  }
  $menu = absint($b['menu'] ?? 0);
  if (!$menu || !wp_get_nav_menu_object($menu)) return new WP_Error('dpc_bad', 'That menu was not found.', ['status' => 400]);
  foreach (wp_get_nav_menu_items($menu) ?: [] as $it) {
    if ((int) $it->object_id === $id && $it->object === $p->post_type) return ['ok' => true, 'already' => true, 'itemId' => (int) $it->ID];
  }
  $item = wp_update_nav_menu_item($menu, 0, [
    'menu-item-object-id' => $id, 'menu-item-object' => $p->post_type, 'menu-item-type' => 'post_type',
    'menu-item-parent-id' => absint($b['parent'] ?? 0), 'menu-item-status' => 'publish',
    'menu-item-title' => sanitize_text_field($b['label'] ?? ''),
  ]);
  if (is_wp_error($item)) return $item;
  return ['ok' => true, 'itemId' => (int) $item];
}

/* ---------- + New WebContent: preview links ---------- */

// A link anyone can open for 3 days, to see a draft as it will look (and to test its speed). Hidden from Google.
function dpc_preview_link(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  $tok = wp_generate_password(24, false, false);
  $exp = time() + 3 * DAY_IN_SECONDS;
  update_post_meta($id, '_dpc_preview', ['t' => $tok, 'exp' => $exp]);
  $url = add_query_arg([$p->post_type === 'page' ? 'page_id' : 'p' => $id, 'dpc_pv' => $tok], home_url('/'));
  return ['ok' => true, 'url' => $url, 'expires' => $exp];
}

// The draft this request may see, or 0
function dpc_preview_ok() {
  $tok = isset($_GET['dpc_pv']) ? sanitize_text_field(wp_unslash($_GET['dpc_pv'])) : '';
  $id = absint($_GET['page_id'] ?? ($_GET['p'] ?? 0));
  if (!$tok || !$id) return 0;
  $m = get_post_meta($id, '_dpc_preview', true);
  return is_array($m) && !empty($m['t']) && hash_equals((string) $m['t'], $tok) && (int) ($m['exp'] ?? 0) > time() ? $id : 0;
}

add_action('pre_get_posts', function ($q) {
  if (is_admin() || !$q->is_main_query() || !dpc_preview_ok()) return;
  $q->set('post_status', ['publish', 'draft', 'pending', 'future', 'private']);
});

add_filter('posts_results', function ($posts, $q) {
  $id = (!is_admin() && $q->is_main_query()) ? dpc_preview_ok() : 0;
  if ($id && count($posts) === 1 && (int) $posts[0]->ID === $id && $posts[0]->post_status !== 'publish') {
    $posts[0]->post_status = 'publish';   // shown as it will look; nothing is saved
    if (!defined('DONOTCACHEPAGE')) define('DONOTCACHEPAGE', true);
    nocache_headers();
    add_action('wp_head', function () { echo "<meta name=\"robots\" content=\"noindex, nofollow\">\n"; }, 1);
    add_filter('show_admin_bar', '__return_false');
  }
  return $posts;
}, 10, 2);

/* ---------- Redirects (the Redirection plugin) ---------- */

function dpc_redirect($from, $to) {
  if (!class_exists('Red_Item')) return ['ok' => false, 'why' => 'The Redirection plugin is not on.'];
  global $wpdb;
  $gid = (int) $wpdb->get_var("SELECT id FROM {$wpdb->prefix}redirection_groups WHERE status = 'enabled' ORDER BY id ASC LIMIT 1");
  if (!$gid) return ['ok' => false, 'why' => 'Redirection has no group.'];
  $res = Red_Item::create(['url' => $from, 'action_data' => ['url' => $to], 'action_type' => 'url',
    'action_code' => 301, 'match_type' => 'url', 'group_id' => $gid]);
  return is_wp_error($res) ? ['ok' => false, 'why' => $res->get_error_message()] : ['ok' => true, 'from' => $from, 'to' => $to];
}

/* ---------- Images from the portal ---------- */

function dpc_media(WP_REST_Request $r) {
  if (!current_user_can('upload_files')) return new WP_Error('dpc_cap', 'The portal user cannot upload images.', ['status' => 403]);
  $b = (array) $r->get_json_params();
  $bytes = base64_decode((string) ($b['data'] ?? ''), true);
  if (!$bytes || strlen($bytes) > 8 * 1024 * 1024) return new WP_Error('dpc_bad', 'The image is missing or too big.', ['status' => 400]);
  $info = @getimagesizefromstring($bytes);
  $types = ['image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'image/gif' => 'gif'];
  if (!$info || !isset($types[$info['mime']])) return new WP_Error('dpc_bad', 'Only JPEG, PNG, WebP or GIF images.', ['status' => 400]);
  $base = sanitize_file_name(pathinfo((string) ($b['name'] ?? 'image'), PATHINFO_FILENAME)) ?: 'image';
  $name = $base . '.' . $types[$info['mime']];
  require_once ABSPATH . 'wp-admin/includes/file.php';
  require_once ABSPATH . 'wp-admin/includes/image.php';
  require_once ABSPATH . 'wp-admin/includes/media.php';
  $tmp = wp_tempnam($name);
  file_put_contents($tmp, $bytes);
  $id = media_handle_sideload(['name' => $name, 'tmp_name' => $tmp], absint($b['post'] ?? 0), sanitize_text_field($b['title'] ?? ''));
  if (is_wp_error($id)) { @unlink($tmp); return $id; }
  $alt = sanitize_text_field($b['alt'] ?? '');
  if ($alt) update_post_meta($id, '_wp_attachment_image_alt', $alt);
  return ['ok' => true, 'id' => $id, 'url' => wp_get_attachment_image_url($id, 'large') ?: wp_get_attachment_url($id)];
}
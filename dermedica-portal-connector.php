<?php
/**
 * Plugin Name: Dermedica Portal Connector
 * Description: Lets the Dermedica staff portal read and update pages and blog posts (titles, SEO, status, redirects) with signed requests. No passwords are shared.
 * Version: 1.4.0
 * Author: Dermedica
 */
if (!defined('ABSPATH')) exit;

define('DPC_NS', 'dermedica-portal/v1');
// The staff portal's address: the only site allowed to show preview pages in a frame and to receive Design view messages
if (!defined('DPC_PORTAL_ORIGIN')) define('DPC_PORTAL_ORIGIN', 'https://dermedicaclinicau-web.github.io');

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
  $r('/item/(?P<id>\d+)/design', 'GET', 'dpc_design_get');
  $r('/item/(?P<id>\d+)/design', 'POST', 'dpc_design_save');
  $r('/item/(?P<id>\d+)/design-undo', 'POST', 'dpc_design_undo');
  $r('/item/(?P<id>\d+)/draft', 'POST', 'dpc_draft_start');
  $r('/item/(?P<id>\d+)/draft-publish', 'POST', 'dpc_draft_publish');
  $r('/item/(?P<id>\d+)/draft-undo', 'POST', 'dpc_draft_undo');
  $r('/item/(?P<id>\d+)/draft-discard', 'POST', 'dpc_draft_discard');
  $r('/activity', 'GET', 'dpc_activity');
});

/* ---------- Who saved what, for the portal's SEO Reports ---------- */

// The WordPress users the portal works as. Their saves are already logged in the portal, with the staff member's name.
function dpc_portal_users() {
  $ids = [];
  $u = (int) get_option('dpc_user');
  if ($u) $ids[$u] = 1;
  if (defined('DPC_FIX_USER')) { $f = get_user_by('login', DPC_FIX_USER); if ($f) $ids[$f->ID] = 1; }
  return $ids;
}

// Saves of pages, posts and Elementor templates between two times (unix seconds): one row per revision,
// plus pages changed with no revision (revisions off, or only Elementor's design changed)
function dpc_activity(WP_REST_Request $r) {
  global $wpdb;
  $until = (int) $r['until'] ?: time();
  $since = max($until - 120 * DAY_IN_SECONDS, (int) $r['since']);
  $a = gmdate('Y-m-d H:i:s', $since); $b = gmdate('Y-m-d H:i:s', $until);
  $types = "'page','post','elementor_library'";
  $revs = $wpdb->get_results($wpdb->prepare(
    "SELECT r.ID, r.post_parent AS pid, r.post_author AS uid, r.post_date_gmt AS at, r.post_name AS name
     FROM {$wpdb->posts} r JOIN {$wpdb->posts} p ON p.ID = r.post_parent
     WHERE r.post_type = 'revision' AND r.post_date_gmt >= %s AND r.post_date_gmt < %s AND p.post_type IN ($types)
     ORDER BY r.post_date_gmt ASC LIMIT 3000", $a, $b));
  $rows = []; $seen = [];
  foreach ($revs as $x) {
    $rows[] = ['rev' => (int) $x->ID, 'pid' => (int) $x->pid, 'uid' => (int) $x->uid, 'at' => $x->at,
      'kind' => strpos((string) $x->name, 'autosave') !== false ? 'auto' : 'save'];
    $seen[(int) $x->pid] = 1;
  }
  $mod = $wpdb->get_results($wpdb->prepare(
    "SELECT ID, post_modified_gmt AS at FROM {$wpdb->posts}
     WHERE post_type IN ($types) AND post_status NOT IN ('auto-draft', 'inherit') AND post_modified_gmt >= %s AND post_modified_gmt < %s
     ORDER BY post_modified_gmt ASC LIMIT 1000", $a, $b));
  foreach ($mod as $x) {
    if (isset($seen[(int) $x->ID])) continue;
    $rows[] = ['rev' => 0, 'pid' => (int) $x->ID, 'uid' => (int) get_post_meta((int) $x->ID, '_edit_last', true), 'at' => $x->at, 'kind' => 'modified'];
  }
  $portal = dpc_portal_users();
  $users = []; $posts = [];
  foreach ($rows as $row) {
    $uid = $row['uid'];
    if ($uid && !isset($users[$uid])) {
      $u = get_userdata($uid);
      $users[$uid] = $u ? ['id' => $uid, 'name' => $u->display_name, 'login' => $u->user_login, 'email' => $u->user_email, 'portal' => isset($portal[$uid])]
        : ['id' => $uid, 'name' => '', 'login' => '', 'email' => '', 'portal' => false];
    }
    $pid = $row['pid'];
    if (!array_key_exists($pid, $posts)) {
      $p = get_post($pid);
      $posts[$pid] = $p ? ['type' => $p->post_type, 'title' => $p->post_title, 'status' => $p->post_status,
        'path' => $p->post_type === 'elementor_library' ? '' : wp_make_link_relative(get_permalink($pid)),
        'elementor' => get_post_meta($pid, '_elementor_edit_mode', true) === 'builder'] : null;
    }
  }
  return ['ok' => true, 'rows' => $rows, 'users' => array_values($users), 'posts' => (object) $posts,
    'fixUser' => defined('DPC_FIX_USER'), 'since' => $since, 'until' => $until];
}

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
  // Who saved it last in WordPress (blank for the portal's own users: the portal records the staff member's name)
  static $portal = null;
  if ($portal === null) $portal = dpc_portal_users();
  $eu = (int) get_post_meta($id, '_edit_last', true);
  $eud = $eu && !isset($portal[$eu]) ? get_userdata($eu) : null;
  $o['editedBy'] = $eud ? $eud->display_name : '';
  // Changes made on the page in the portal, waiting on a copy to be published
  if ($o['elementor'] && $p->post_status !== 'draft') { $c = dpc_draft_of($id); $o['pending'] = $c ? dpc_draft_info($id, $c) : null; }
  if ($full) {
    $o['excerpt'] = $p->post_excerpt;
    // Elementor pages: the text block the portal made (null when there isn't one)
    $o['content'] = $o['elementor'] ? dpc_content_get($id) : $p->post_content;
    $o['portalBlock'] = $o['elementor'] && $o['content'] !== null;
    // Classic content (no blocks) as WordPress shows it, with its automatic paragraphs, so the editor reads it the same way.
    // Not for other page builders' shortcodes, which the editor keeps exactly as they are.
    $raw = (string) $p->post_content;
    if (!$o['elementor'] && trim($raw) !== '' && !has_blocks($raw) && !preg_match('/\[(vc_|et_pb_|fusion_|av_|tatsu_|cs_|themify_|mk_|zn_)/i', $raw)) {
      $o['contentView'] = wpautop($raw);
    }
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
    'order' => 'DESC', 'no_found_rows' => true, 's' => sanitize_text_field((string) $r['search']),
    'meta_query' => [['key' => '_dpc_draft_of', 'compare' => 'NOT EXISTS']]]);   // the portal's hidden copies stay out of the list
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
function dpc_content_block($html, $container, $cls = 'dpc-content') {
  $nid = function () { return substr(md5(uniqid('', true)), 0, 7); };
  $w = ['id' => $nid(), 'elType' => 'widget', 'widgetType' => 'text-editor', 'isInner' => false, 'elements' => [],
    'settings' => ['editor' => $html, '_css_classes' => $cls]];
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
  // The same link while it has more than a day left, so a preview or page view that's already open keeps working
  $m = get_post_meta($id, '_dpc_preview', true);
  if (is_array($m) && !empty($m['t']) && (int) ($m['exp'] ?? 0) > time() + DAY_IN_SECONDS) {
    $tok = (string) $m['t'];
    $exp = (int) $m['exp'];
  } else {
    $tok = wp_generate_password(24, false, false);
    $exp = time() + 3 * DAY_IN_SECONDS;
    update_post_meta($id, '_dpc_preview', ['t' => $tok, 'exp' => $exp]);
  }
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
  if ($id && count($posts) === 1 && (int) $posts[0]->ID === $id) {
    if ($posts[0]->post_status !== 'publish') $posts[0]->post_status = 'publish';   // a draft shown as it will look; nothing is saved
    if (!defined('DONOTCACHEPAGE')) define('DONOTCACHEPAGE', true);
    nocache_headers();
    add_action('wp_head', function () { echo "<meta name=\"robots\" content=\"noindex, nofollow\">\n"; }, 1);
    add_filter('show_admin_bar', '__return_false');
    // The portal can show it in a frame (and only the portal)
    header_remove('X-Frame-Options');
    header("Content-Security-Policy: frame-ancestors 'self' " . DPC_PORTAL_ORIGIN);
    if (!empty($_GET['dpc_design'])) add_action('wp_footer', function () use ($id) { dpc_design_script($id); }, 999);
  }
  return $posts;
}, 10, 2);

// A preview link stays on its own address. WordPress would otherwise send a live page to its normal address and drop the link.
add_filter('redirect_canonical', function ($to) { return !empty($_GET['dpc_pv']) && dpc_preview_ok() ? false : $to; });

/* ---------- + New WebContent: Design view (Elementor drafts) ---------- */

// Widgets whose words can be changed from the portal: widget type => [setting => mode].
// Modes: text (plain words), inline (bold, italics and links kept), html (a text block).
// A * is a list (icon list items, accordion and toggle items): "icon_list.2.text" is the third item's text.
function dpc_design_keys() {
  return [
    'heading' => ['title' => 'inline'],
    'text-editor' => ['editor' => 'html'],
    'button' => ['text' => 'text'],
    'icon-box' => ['title_text' => 'text', 'description_text' => 'text'],
    'image-box' => ['title_text' => 'text', 'description_text' => 'text'],
    'icon-list' => ['icon_list.*.text' => 'text'],
    'accordion' => ['tabs.*.tab_title' => 'text', 'tabs.*.tab_content' => 'html'],
    'toggle' => ['tabs.*.tab_title' => 'text', 'tabs.*.tab_content' => 'html'],
    'call-to-action' => ['title' => 'text', 'description' => 'text', 'button' => 'text'],
  ];
}

// The setting a key points to: [path inside settings, mode], or null (not a key that can be changed, or no such list item)
function dpc_design_key($type, $key, $settings) {
  $keys = dpc_design_keys();
  foreach ($keys[$type] ?? [] as $pat => $mode) {
    if (!preg_match('/^' . str_replace('\*', '(\d{1,3})', preg_quote($pat, '/')) . '$/', $key)) continue;
    $path = explode('.', $key);
    if (count($path) === 3) {
      $path[1] = (int) $path[1];
      if (!is_array($settings[$path[0]][$path[1]] ?? null)) return null;
    }
    return [$path, $mode];
  }
  return null;
}

function dpc_inline_tags() {
  return ['strong' => [], 'b' => [], 'em' => [], 'i' => [], 'u' => [], 'br' => [],
    'span' => ['class' => [], 'style' => []], 'a' => ['href' => [], 'target' => [], 'rel' => []]];
}

// Where an element sits in the page's Elementor data (any depth), or null
function dpc_el_path($els, $id, $path = []) {
  foreach ((array) $els as $k => $el) {
    if (!is_array($el)) continue;
    if ((string) ($el['id'] ?? '') === $id) return array_merge($path, [$k]);
    if (!empty($el['elements'])) {
      $hit = dpc_el_path($el['elements'], $id, array_merge($path, [$k, 'elements']));
      if ($hit) return $hit;
    }
  }
  return null;
}

function dpc_top_index($data, $id) {
  foreach ($data as $i => $el) if (is_array($el) && (string) ($el['id'] ?? '') === $id) return $i;
  return -1;
}

// The page's sections: heading, first words, whether it holds the portal's text block, and where it's hidden
function dpc_design_get(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  if (get_post_meta($id, '_elementor_edit_mode', true) !== 'builder') return ['ok' => true, 'elementor' => false, 'sections' => []];
  $data = json_decode((string) get_post_meta($id, '_elementor_data', true), true);
  $out = [];
  foreach ((array) $data as $i => $sec) {
    $heads = []; $texts = []; $kinds = [];
    dpc_layout_scan($sec, $heads, $texts, $kinds);
    $s = is_array($sec['settings'] ?? null) ? $sec['settings'] : [];
    $out[] = ['i' => (int) $i, 'id' => (string) ($sec['id'] ?? ''), 'heading' => $heads[0] ?? '',
      'text' => mb_substr(trim(implode(' ', $texts)), 0, 120), 'portal' => dpc_content_find([$sec]) !== null,
      'hide' => ['desktop' => !empty($s['hide_desktop']), 'tablet' => !empty($s['hide_tablet']), 'mobile' => !empty($s['hide_mobile'])]];
  }
  $log = get_post_meta($id, '_dpc_design_log', true);
  return ['ok' => true, 'elementor' => true, 'sections' => $out, 'canUndo' => is_array($log) && $log ? (string) $log[0]['fid'] : ''];
}

// ops: text { el, key, value } · move { el, dir } · hide { el, device, on } · remove { el } · add { from, si, at }
// Drafts and scheduled pages only. The last 5 changes are kept so they can be undone, newest first.
function dpc_design_save(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  if ($p->post_status === 'publish') return new WP_Error('dpc_live', "It's live on the website. Change live pages in Elementor, so nothing changes by accident.", ['status' => 409]);
  if (get_post_meta($id, '_elementor_edit_mode', true) !== 'builder') return new WP_Error('dpc_bad', 'This page is not built with Elementor.', ['status' => 400]);
  $b = (array) $r->get_json_params();
  $fid = preg_replace('/[^a-z0-9_-]/i', '', (string) ($b['fid'] ?? ''));
  $ops = array_slice((array) ($b['ops'] ?? []), 0, 40);
  if (!$fid || !$ops) return new WP_Error('dpc_bad', 'Nothing to change.', ['status' => 400]);
  $raw = (string) get_post_meta($id, '_elementor_data', true);
  $data = json_decode($raw, true);
  if (!is_array($data)) return new WP_Error('dpc_bad', "The page's design could not be read.", ['status' => 400]);
  $keys = dpc_design_keys();
  $done = 0; $skipped = [];
  foreach ($ops as $o) {
    $o = (array) $o;
    $op = (string) ($o['op'] ?? '');
    $el = (string) ($o['el'] ?? '');
    if ($op === 'text') {
      $path = dpc_el_path($data, $el);
      if (!$path) { $skipped[] = 'shared'; continue; }   // not in this page's own data: a shared template
      $ref = &$data;
      foreach ($path as $k) $ref = &$ref[$k];
      if (!is_array($ref['settings'] ?? null)) $ref['settings'] = [];
      $spec = dpc_design_key((string) ($ref['widgetType'] ?? ''), (string) ($o['key'] ?? ''), $ref['settings']);
      if (!$spec) { unset($ref); $skipped[] = 'not_text'; continue; }
      $v = (string) ($o['value'] ?? '');
      $set = &$ref['settings'];
      foreach ($spec[0] as $k) $set = &$set[$k];
      $set = $spec[1] === 'html' ? wp_kses_post($v) : ($spec[1] === 'inline' ? wp_kses($v, dpc_inline_tags()) : esc_html($v));
      unset($set, $ref);
      $done++;
      continue;
    }
    if ($op === 'image') {   // a new photo in an Image or Image box widget (uploaded to the Media Library first)
      $path = dpc_el_path($data, $el);
      if (!$path) { $skipped[] = 'shared'; continue; }
      $ref = &$data;
      foreach ($path as $k) $ref = &$ref[$k];
      $aid = absint($o['img'] ?? 0);
      $url = $aid && get_post_type($aid) === 'attachment' ? wp_get_attachment_url($aid) : '';
      if (!$url || !in_array((string) ($ref['widgetType'] ?? ''), ['image', 'image-box'], true)) { unset($ref); $skipped[] = 'not_image'; continue; }
      if (!is_array($ref['settings'] ?? null)) $ref['settings'] = [];
      $ref['settings']['image'] = ['url' => $url, 'id' => $aid, 'size' => '', 'alt' => '', 'source' => 'library'];
      unset($ref);
      $done++;
      continue;
    }
    if ($op === 'insert') {   // a new section with a text block (a section or FAQ the check suggested): before the last section
      $html = wp_kses_post((string) ($o['value'] ?? ''));
      if (trim(wp_strip_all_tags($html)) === '') { $skipped[] = 'empty'; continue; }
      $at = (int) ($o['at'] ?? -1);
      $at = $at < 0 ? max(0, count($data) - 1) : min(count($data), $at);
      array_splice($data, $at, 0, [dpc_content_block($html, ($data[0]['elType'] ?? '') === 'container', '')]);
      $done++;
      continue;
    }
    if ($op === 'add') {
      $from = absint($o['from'] ?? 0);
      $si = (int) ($o['si'] ?? -1);
      $src = $from && get_post_meta($from, '_elementor_edit_mode', true) === 'builder'
        ? json_decode((string) get_post_meta($from, '_elementor_data', true), true) : null;
      if (!is_array($src) || !isset($src[$si])) { $skipped[] = 'no_source'; continue; }
      $at = max(0, min(count($data), (int) ($o['at'] ?? count($data))));
      array_splice($data, $at, 0, [dpc_new_ids($src[$si])]);
      $done++;
      continue;
    }
    $i = dpc_top_index($data, $el);
    if ($i < 0) { $skipped[] = 'not_found'; continue; }
    if ($op === 'move') {
      $j = $i + ((int) ($o['dir'] ?? 1) < 0 ? -1 : 1);
      if ($j < 0 || $j >= count($data)) { $skipped[] = 'edge'; continue; }
      $t = $data[$i]; $data[$i] = $data[$j]; $data[$j] = $t;
      $done++;
    } elseif ($op === 'hide') {
      $dev = in_array($o['device'] ?? '', ['desktop', 'tablet', 'mobile'], true) ? $o['device'] : 'mobile';
      if (!is_array($data[$i]['settings'] ?? null)) $data[$i]['settings'] = [];
      $data[$i]['settings']['hide_' . $dev] = !empty($o['on']) ? 'hidden-' . $dev : '';
      $done++;
    } elseif ($op === 'remove') {
      array_splice($data, $i, 1);
      $done++;
    }
  }
  $log = get_post_meta($id, '_dpc_design_log', true);
  if (!is_array($log)) $log = [];
  if (!$done) return ['ok' => true, 'changed' => 0, 'skipped' => $skipped, 'canUndo' => $log ? (string) $log[0]['fid'] : ''];
  update_post_meta($id, '_elementor_data', wp_slash(wp_json_encode($data)));
  delete_post_meta($id, '_elementor_element_cache');
  delete_post_meta($id, '_elementor_css');   // Elementor makes the page's styles again on the next view
  array_unshift($log, ['fid' => $fid, 'at' => time(), 'before' => $raw, 'after_hash' => md5((string) get_post_meta($id, '_elementor_data', true))]);
  update_post_meta($id, '_dpc_design_log', wp_slash(array_slice($log, 0, 5)));
  kses_remove_filters(); wp_update_post(['ID' => $id]); kses_init();   // a new "last modified" date
  clean_post_cache($id);
  return ['ok' => true, 'changed' => $done, 'skipped' => $skipped, 'canUndo' => $fid];
}

// Puts back the newest change, if the page hasn't been edited since
function dpc_design_undo(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  $fid = preg_replace('/[^a-z0-9_-]/i', '', (string) (((array) $r->get_json_params())['fid'] ?? ''));
  $log = get_post_meta($id, '_dpc_design_log', true);
  if (!is_array($log) || !$log || (string) $log[0]['fid'] !== $fid) return ['ok' => false, 'code' => 'not_found', 'message' => 'Only the newest change can be undone.'];
  if (md5((string) get_post_meta($id, '_elementor_data', true)) !== $log[0]['after_hash']) return ['ok' => false, 'code' => 'changed', 'message' => 'The page has been edited since.'];
  update_post_meta($id, '_elementor_data', wp_slash($log[0]['before']));
  delete_post_meta($id, '_elementor_element_cache');
  delete_post_meta($id, '_elementor_css');
  array_shift($log);
  update_post_meta($id, '_dpc_design_log', wp_slash($log));
  clean_post_cache($id);
  return ['ok' => true, 'canUndo' => $log ? (string) $log[0]['fid'] : ''];
}

/* ---------- Edit on the page: live Elementor pages and posts are changed on a copy ---------- */
// The copy is a draft with the same design and the same element ids, so its styles match. The portal's Design view
// edits it. Publishing puts its design on the live page, and the live page's previous design is kept so it can be undone.

// The open copy of a page, or 0 (a copy that was deleted or binned is forgotten)
function dpc_draft_of($id) {
  $c = (int) get_post_meta($id, '_dpc_draft', true);
  if (!$c) return 0;
  $p = get_post($c);
  if (!$p || $p->post_status === 'trash' || (int) get_post_meta($c, '_dpc_draft_of', true) !== (int) $id) {
    delete_post_meta($id, '_dpc_draft');
    return 0;
  }
  return $c;
}

function dpc_draft_info($id, $c) {
  return ['id' => (int) $c, 'by' => (string) get_post_meta($c, '_dpc_draft_by', true), 'at' => (int) get_post_meta($c, '_dpc_draft_at', true),
    'changed' => md5((string) get_post_meta($c, '_elementor_data', true)) !== md5((string) get_post_meta($id, '_elementor_data', true)),
    'elementorUrl' => admin_url('post.php?post=' . (int) $c . '&action=elementor')];
}

function dpc_draft_drop($id, $c) {
  delete_post_meta($id, '_dpc_draft');
  if ($c) wp_delete_post($c, true);
}

// WP-Optimize: clear the page's cached copy (the Fixes plugin's version when it's there)
function dpc_purge($id) {
  if (function_exists('dpcfix_purge')) { dpcfix_purge($id); return; }
  clean_post_cache($id);
  if (class_exists('WPO_Page_Cache')) {
    if (method_exists('WPO_Page_Cache', 'delete_single_post_cache')) WPO_Page_Cache::delete_single_post_cache($id);
    elseif (method_exists('WPO_Page_Cache', 'delete_cache_by_url')) WPO_Page_Cache::delete_cache_by_url(get_permalink($id));
  }
}

// After Elementor data changes outside Elementor: its caches, the page's styles, its plain-text copy, and the page cache
function dpc_elementor_refresh($id) {
  delete_post_meta($id, '_elementor_element_cache');
  $css = false;
  if (class_exists('\Elementor\Core\Files\CSS\Post')) {
    try { \Elementor\Core\Files\CSS\Post::create($id)->update(); $css = true; }
    catch (\Throwable $e) { error_log('Dermedica Portal: styles not rebuilt for ' . $id . ': ' . $e->getMessage()); }
  }
  if (!$css) delete_post_meta($id, '_elementor_css');
  $plain = false;   // the plain-text copy Elementor keeps in post_content (search, RSS, SEO plugins)
  try {
    if (class_exists('\Elementor\Plugin')) {
      $el = \Elementor\Plugin::$instance;
      $doc = isset($el->documents) ? $el->documents->get($id, false) : null;
      if ($doc && method_exists($doc, 'save_plain_text')) { $doc->save_plain_text(); $plain = true; }
      elseif (isset($el->db) && method_exists($el->db, 'save_plain_text')) { $el->db->save_plain_text($id); $plain = true; }
    }
  } catch (\Throwable $e) { error_log('Dermedica Portal: plain text not saved for ' . $id . ': ' . $e->getMessage()); }
  if (!$plain) { kses_remove_filters(); wp_update_post(['ID' => $id]); kses_init(); }
  clean_post_cache($id);
  dpc_purge($id);
}

// In WordPress → Pages, a copy is labelled so nobody publishes it by hand
add_filter('display_post_states', function ($states, $post) {
  if ($post && get_post_meta($post->ID, '_dpc_draft_of', true)) $states['dpc_copy'] = 'Changes from the staff portal (not live)';
  return $states;
}, 10, 2);

function dpc_draft_start(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  if (get_post_meta($id, '_elementor_edit_mode', true) !== 'builder') return new WP_Error('dpc_bad', 'This is not built with Elementor.', ['status' => 400]);
  $c = dpc_draft_of($id);
  if ($c) return ['ok' => true, 'created' => false, 'draft' => dpc_draft_info($id, $c)];
  $b = (array) $r->get_json_params();
  $c = wp_insert_post(wp_slash(['post_type' => $p->post_type, 'post_status' => 'draft', 'post_title' => $p->post_title,
    'post_content' => $p->post_content, 'post_excerpt' => $p->post_excerpt, 'post_parent' => $p->post_parent,
    'menu_order' => $p->menu_order, 'post_author' => get_current_user_id()]), true);
  if (is_wp_error($c)) return $c;
  foreach (['_elementor_data', '_elementor_edit_mode', '_elementor_template_type', '_elementor_version', '_elementor_pro_version',
    '_wp_page_template', '_elementor_page_settings', '_thumbnail_id'] as $k) {
    $v = get_post_meta($id, $k, true);
    if ($v !== '' && $v !== null && $v !== false) update_post_meta($c, $k, wp_slash($v));
  }
  if ($p->post_type === 'post') wp_set_post_categories($c, wp_get_post_categories($id));
  update_post_meta($c, '_dpc_draft_of', $id);
  update_post_meta($c, '_dpc_base', md5((string) get_post_meta($id, '_elementor_data', true)));
  update_post_meta($c, '_dpc_draft_by', sanitize_text_field((string) ($b['by'] ?? '')));
  update_post_meta($c, '_dpc_draft_at', time());
  update_post_meta($id, '_dpc_draft', $c);
  return ['ok' => true, 'created' => true, 'draft' => dpc_draft_info($id, $c)];
}

// The copy's design goes on the live page. Stops if the live page was edited after the copy was made.
function dpc_draft_publish(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  $fid = preg_replace('/[^a-z0-9_-]/i', '', (string) (((array) $r->get_json_params())['fid'] ?? ''));
  if (!$fid) return new WP_Error('dpc_bad', 'Nothing to publish.', ['status' => 400]);
  $c = dpc_draft_of($id);
  if (!$c) return ['ok' => false, 'code' => 'none', 'message' => 'There are no changes waiting.'];
  $live = (string) get_post_meta($id, '_elementor_data', true);
  if (md5($live) !== (string) get_post_meta($c, '_dpc_base', true)) return ['ok' => false, 'code' => 'changed', 'message' => 'The live page was edited since.'];
  $new = (string) get_post_meta($c, '_elementor_data', true);
  $ps = get_post_meta($c, '_elementor_page_settings', true);
  if ($new === $live) { dpc_draft_drop($id, $c); return ['ok' => false, 'code' => 'same', 'message' => 'Nothing was changed.']; }
  $log = get_post_meta($id, '_dpc_publish_log', true);
  if (!is_array($log)) $log = [];
  array_unshift($log, ['fid' => $fid, 'at' => time(), 'before' => $live,
    'settings' => get_post_meta($id, '_elementor_page_settings', true), 'after_hash' => md5($new)]);
  update_post_meta($id, '_dpc_publish_log', wp_slash(array_slice($log, 0, 2)));
  update_post_meta($id, '_elementor_data', wp_slash($new));
  if (is_array($ps)) update_post_meta($id, '_elementor_page_settings', wp_slash($ps));
  dpc_draft_drop($id, $c);
  dpc_elementor_refresh($id);
  return ['ok' => true, 'fid' => $fid, 'item' => dpc_out(get_post($id), true)];
}

// Puts the live page back as it was before the last publish, if it hasn't been edited since
function dpc_draft_undo(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  $fid = preg_replace('/[^a-z0-9_-]/i', '', (string) (((array) $r->get_json_params())['fid'] ?? ''));
  $log = get_post_meta($id, '_dpc_publish_log', true);
  if (!is_array($log) || !$log || (string) $log[0]['fid'] !== $fid) {
    return ['ok' => false, 'code' => 'not_found', 'message' => 'Only the last change published from the portal can be undone.'];
  }
  if (md5((string) get_post_meta($id, '_elementor_data', true)) !== $log[0]['after_hash']) {
    return ['ok' => false, 'code' => 'changed', 'message' => 'The page has been edited since.'];
  }
  update_post_meta($id, '_elementor_data', wp_slash($log[0]['before']));
  if (is_array($log[0]['settings'])) update_post_meta($id, '_elementor_page_settings', wp_slash($log[0]['settings']));
  else delete_post_meta($id, '_elementor_page_settings');
  array_shift($log);
  update_post_meta($id, '_dpc_publish_log', wp_slash($log));
  dpc_elementor_refresh($id);
  return ['ok' => true, 'item' => dpc_out(get_post($id), true)];
}

function dpc_draft_discard(WP_REST_Request $r) {
  $id = (int) $r['id'];
  $p = dpc_post_or_error($id);
  if (is_wp_error($p)) return $p;
  dpc_draft_drop($id, dpc_draft_of($id));
  return ['ok' => true];
}

// The Design view script, added to a draft's preview when the portal opens it with &dpc_design=1.
// Makes the words clickable and adds section tools. It only sends messages to the portal; it can't save anything itself.
function dpc_design_script($id) {
  $js = <<<'JS'
(function () {
  var P = __P__, ID = __ID__;
  var inFrame = window.parent !== window;
  var send = function (m) { m.t = 'dpc'; if (inFrame) window.parent.postMessage(m, P); };
  var root = document.querySelector('.elementor.elementor-' + ID);
  var w = window.innerWidth, DEV = w < 768 ? 'mobile' : w < 1025 ? 'tablet' : 'desktop';
  var NAME = { mobile: 'phones', tablet: 'tablets', desktop: 'computers' };
  var css = document.createElement('style');
  css.textContent = '.dpc-sec{position:relative}.dpc-sec:hover{outline:2px dashed #1D9E75;outline-offset:-2px}' +
    '.dpc-bar{position:absolute;top:6px;right:6px;z-index:99999;display:none;gap:3px}.dpc-sec:hover>.dpc-bar{display:flex}' +
    '.dpc-b{font:600 12px/1 system-ui,sans-serif!important;border:0!important;border-radius:6px!important;background:#0F6E56!important;color:#fff!important;padding:7px 9px!important;cursor:pointer;margin:0!important;box-shadow:none!important}' +
    '.dpc-add{position:absolute!important;left:50%;top:4px;transform:translateX(-50%);z-index:99999;width:26px;height:26px;padding:0!important;border-radius:50%!important;opacity:.35}' +
    '.dpc-add:hover{opacity:1}.dpc-add-end{top:auto;bottom:4px}' +
    '.dpc-ed{outline:1px dashed rgba(55,138,221,.55);outline-offset:2px;cursor:text}.dpc-ed:focus{outline:2px solid #378ADD}' +
    '.dpc-hid{opacity:.35}.dpc-tag{position:absolute;left:6px;top:6px;z-index:99999;font:600 11px system-ui,sans-serif;background:#FAEEDA;color:#633806;padding:3px 8px;border-radius:999px}' +
    '.dpc-note{position:fixed;bottom:10px;left:10px;z-index:99999;font:13px system-ui,sans-serif;background:#fff;color:#111;border:1px solid #ccc;padding:8px 10px;border-radius:8px}' +
    '.dpc-img{cursor:pointer;outline:2px dashed rgba(29,158,117,.65);outline-offset:-2px}.dpc-img:hover{outline-style:solid}' +
    '.elementor-widget-accordion .elementor-tab-content,.elementor-widget-toggle .elementor-tab-content{display:block!important}' +
    '.dpc-flash{position:absolute;z-index:99998;pointer-events:none;border-radius:6px;background:rgba(250,204,21,.35);box-shadow:0 0 0 2px #f59e0b;animation:dpcf 2.8s ease-out forwards}' +
    '@keyframes dpcf{0%,70%{opacity:1}100%{opacity:0}}';
  document.head.appendChild(css);
  if (!inFrame) {
    var n = document.createElement('div');
    n.className = 'dpc-note';
    n.textContent = 'Design mode. Open it from the portal to save changes.';
    document.body.appendChild(n);
  }
  if (!root) { send({ type: 'ready', ok: false }); return; }
  // Links and forms do nothing while designing
  document.addEventListener('click', function (e) { if (e.target.closest('a')) e.preventDefault(); }, true);
  document.addEventListener('submit', function (e) { e.preventDefault(); }, true);

  // The words. A key with * is a list (icon list items, accordion and toggle items): the nth match is item n.
  var KEYS = { heading: [['title', '.elementor-heading-title', 'inline']], 'text-editor': [['editor', '', 'html']],
    button: [['text', '.elementor-button-text', 'text']],
    'icon-box': [['title_text', '.elementor-icon-box-title', 'text'], ['description_text', '.elementor-icon-box-description', 'text']],
    'image-box': [['title_text', '.elementor-image-box-title', 'text'], ['description_text', '.elementor-image-box-description', 'text']],
    'icon-list': [['icon_list.*.text', '.elementor-icon-list-text', 'text']],
    accordion: [['tabs.*.tab_title', '.elementor-accordion-title', 'text'], ['tabs.*.tab_content', '.elementor-tab-content', 'html']],
    toggle: [['tabs.*.tab_title', '.elementor-toggle-title', 'text'], ['tabs.*.tab_content', '.elementor-tab-content', 'html']],
    'call-to-action': [['title', '.elementor-cta__title', 'text'], ['description', '.elementor-cta__description', 'text'],
      ['button', '.elementor-cta__button', 'text']] };
  var IMGS = { image: 'img', 'image-box': '.elementor-image-box-img img' };
  root.querySelectorAll('[data-element_type="widget"]').forEach(function (wg) {
    var type = String(wg.getAttribute('data-widget_type') || '').split('.')[0];
    var box = wg.querySelector(':scope > .elementor-widget-container') || wg;
    (KEYS[type] || []).forEach(function (k) {
      var list = k[0].indexOf('*') !== -1;
      var els = list ? Array.prototype.slice.call(box.querySelectorAll(k[1])) : [k[1] ? box.querySelector(k[1]) : box];
      els.forEach(function (el, n) {
        if (!el) return;
        if (k[2] !== 'html' && el.children.length === 1 && el.firstElementChild.tagName === 'A') el = el.firstElementChild;
        var key = list ? k[0].replace('*', n) : k[0];
        el.setAttribute('contenteditable', 'true');
        el.classList.add('dpc-ed');
        var start = el.innerHTML;
        var save = function () {
          if (el.innerHTML === start) return;
          start = el.innerHTML;
          send({ type: 'text', el: wg.getAttribute('data-id'), key: key,
            value: k[2] === 'text' ? el.innerText.replace(/\s+/g, ' ').trim() : el.innerHTML });
        };
        el._dpcSave = save;   // the check's Fix and Add link save through this too
        el._dpcMode = k[2];
        el.addEventListener('focus', function () { start = el.innerHTML; });
        el.addEventListener('click', function (e) { e.stopPropagation(); });   // an accordion title doesn't open and close while typing
        el.addEventListener('blur', save);
        el.addEventListener('keydown', function (e) { if (k[2] !== 'html' && e.key === 'Enter') { e.preventDefault(); el.blur(); } });
        el.addEventListener('paste', function (e) {
          e.preventDefault();
          document.execCommand('insertText', false, (e.clipboardData || window.clipboardData).getData('text/plain'));
        });
      });
    });
    // Photos: click one to replace it (the portal asks for the file)
    var img = IMGS[type] && box.querySelector(IMGS[type]);
    if (img) {
      img.classList.add('dpc-img');
      img.title = 'Click to change the photo';
      img.addEventListener('click', function (e) {
        e.preventDefault(); e.stopPropagation();
        send({ type: 'image', el: wg.getAttribute('data-id'), key: 'image' });
      });
    }
  });
  // Requests from the portal's check: show some words, change them, or turn them into a link.
  // A change is made in the page and saved exactly like typing it.
  var fold = function (s) { return String(s || '').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/\s/g, ' ').toLowerCase(); };
  var inNodes = function (box, want) {
    var w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT), n;
    while ((n = w.nextNode())) { var at = fold(n.data).indexOf(want); if (at >= 0) return { node: n, at: at }; }
    return null;
  };
  var flash = function (range) {
    var host = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    if (host) host.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setTimeout(function () {
      var r = range.getBoundingClientRect(), b = document.createElement('div');
      b.className = 'dpc-flash';
      b.style.cssText = 'top:' + (r.top + window.scrollY - 4) + 'px;left:' + (r.left + window.scrollX - 4) + 'px;width:' + (r.width + 8) + 'px;height:' + (r.height + 8) + 'px';
      document.body.appendChild(b);
      setTimeout(function () { b.remove(); }, 2800);
    }, 450);
  };
  window.addEventListener('message', function (e) {
    if (e.origin !== P || !e.data || e.data.t !== 'dpc-cmd') return;
    var c = e.data;
    var reply = function (o) { o.type = 'result'; o.id = c.id; send(o); };
    var want = fold(c.type === 'find' ? c.text : c.find).replace(/\s+/g, ' ').trim();
    if (!want) return reply({ ok: false, why: 'not_found' });
    var eds = Array.prototype.slice.call(root.querySelectorAll('.dpc-ed')), hit = null, el = null;
    for (var i = 0; i < eds.length && !hit; i++) { hit = inNodes(eds[i], want); if (hit) el = eds[i]; }
    if (!hit && c.type === 'find') hit = inNodes(root, want);
    if (!hit) {
      var whole = eds.filter(function (x) { return fold(x.textContent).replace(/\s+/g, ' ').indexOf(want) >= 0; })[0];
      if (whole && c.type === 'find') { var r0 = document.createRange(); r0.selectNodeContents(whole); flash(r0); return reply({ ok: true }); }
      return reply({ ok: false, why: whole ? 'split' : fold(root.textContent).replace(/\s+/g, ' ').indexOf(want) >= 0 ? 'locked' : 'not_found' });
    }
    var range = document.createRange();
    range.setStart(hit.node, hit.at);
    range.setEnd(hit.node, hit.at + want.length);
    if (c.type === 'find') { flash(range); return reply({ ok: true }); }
    if (c.type === 'link') {
      if (el._dpcMode === 'text') return reply({ ok: false, why: 'no_links' });
      if (hit.node.parentElement.closest('a')) return reply({ ok: false, why: 'already_link' });
      var a = document.createElement('a');
      a.setAttribute('href', String(c.href || ''));
      range.surroundContents(a);
    } else {
      var old = hit.node.data.substr(hit.at, want.length), t = String(c.text || '');
      if (/^[A-Z]/.test(old) && /^[a-z]/.test(t)) t = t.charAt(0).toUpperCase() + t.slice(1);   // a capital at the start stays
      range.deleteContents();
      range.insertNode(document.createTextNode(t));
      el.normalize();
    }
    el._dpcSave();
    var done = document.createRange();
    done.selectNodeContents(el);
    flash(done);
    reply({ ok: true });
  });

  // The sections: move, hide on this kind of device, remove, and + to add one
  var tops = Array.prototype.filter.call(root.querySelectorAll('[data-element_type="section"],[data-element_type="container"]'), function (s) {
    var p = s.parentElement && s.parentElement.closest('[data-element_type]');
    return !p || !root.contains(p);
  });
  var btn = function (a, label, title) { return '<button type="button" class="dpc-b" data-a="' + a + '" title="' + title + '">' + label + '</button>'; };
  var plus = function (s, at, end) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'dpc-b dpc-add' + (end ? ' dpc-add-end' : '');
    b.textContent = '+';
    b.title = 'Add a section here';
    b.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); send({ type: 'add', at: at }); });
    s.appendChild(b);
  };
  tops.forEach(function (s, i) {
    s.classList.add('dpc-sec');
    var hidden = s.classList.contains('elementor-hidden-' + DEV);
    if (hidden) {
      s.classList.add('dpc-hid');
      s.style.setProperty('display', s.getAttribute('data-element_type') === 'container' ? 'flex' : 'block', 'important');
      var tag = document.createElement('span');
      tag.className = 'dpc-tag';
      tag.textContent = 'Hidden on ' + NAME[DEV];
      s.appendChild(tag);
    }
    var bar = document.createElement('div');
    bar.className = 'dpc-bar';
    bar.innerHTML = btn('up', '↑', 'Move up') + btn('down', '↓', 'Move down') +
      btn('hide', (hidden ? 'Show on ' : 'Hide on ') + NAME[DEV], '') + btn('remove', '✕', 'Remove this section');
    bar.addEventListener('click', function (e) {
      var b = e.target.closest('[data-a]');
      if (!b) return;
      e.preventDefault(); e.stopPropagation();
      send({ type: 'section', act: b.getAttribute('data-a'), el: s.getAttribute('data-id'), i: i, device: DEV, on: !hidden });
    });
    s.appendChild(bar);
    plus(s, i, false);
    if (i === tops.length - 1) plus(s, tops.length, true);
  });

  // Where the page was scrolled to, kept when the portal reloads it after a change
  var y = Number(new URLSearchParams(location.search).get('dpc_y') || 0);
  if (y) window.addEventListener('load', function () { window.scrollTo(0, y); });
  var tm = 0;
  window.addEventListener('scroll', function () {
    clearTimeout(tm);
    tm = setTimeout(function () { send({ type: 'scroll', y: Math.round(window.scrollY) }); }, 200);
  });
  send({ type: 'ready', ok: true, sections: tops.length, device: DEV });
})();
JS;
  echo '<script id="dpc-design">' . str_replace(['__P__', '__ID__'], [wp_json_encode(DPC_PORTAL_ORIGIN), (string) (int) $id], $js) . "</script>\n";
}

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
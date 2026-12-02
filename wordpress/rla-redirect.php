<?php
/**
 * Plugin Name: RLA – send visitors to the main site
 * Description: Redirects public pages on cms.redlanternanalytica.com to www.redlanternanalytica.com so Google lists the main site. Admin, login, the API, feeds and uploads are unaffected.
 *
 * Install: upload to wp-content/mu-plugins/ (create the folder if needed). Delete the file to undo.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

add_action( 'template_redirect', function () {
	$host   = strtolower( $_SERVER['HTTP_HOST'] ?? '' );
	$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
	$path   = (string) wp_parse_url( $_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH );

	// Logged-in editors keep previews and Elementor; feeds and /wp-content/ are read through www.
	if (
		'cms.redlanternanalytica.com' !== $host
		|| ! in_array( $method, array( 'GET', 'HEAD' ), true )
		|| is_user_logged_in() || is_preview()
		|| is_feed() || is_robots() || is_favicon() || is_404()
		|| get_query_var( 'sitemap' )
		|| 0 === strpos( $path, '/wp-' )
	) {
		return;
	}

	if ( is_front_page() ) {
		$to = '/';
	} elseif ( is_search() ) {
		$to = '/search?q=' . rawurlencode( get_search_query( false ) );
	} elseif ( is_singular( 'post' ) ) {
		$to = '/article/' . get_queried_object()->post_name;
	} elseif ( is_page() ) {
		$to = '/' . get_queried_object()->post_name;
	} elseif ( is_category() ) {
		$to = '/' . get_queried_object()->slug;
	} else {
		$to = '/articles';
	}

	wp_redirect( 'https://www.redlanternanalytica.com' . $to, 301 );
	exit;
}, 1 );

<?php
/**
 * Plugin Name: RLA instant refresh
 * Description: Tells the Next.js site (redlanternanalytica.com) to refresh a post or page as soon as it is saved, so edits show up in seconds instead of when the cache expires.
 *
 * Install: copy this file to wp-content/mu-plugins/ (create the folder if needed), or paste
 * everything below the opening tag into the "Code Snippets" plugin.
 *
 * Then add to wp-config.php, with the same value as REVALIDATE_SECRET on Vercel:
 *   define( 'RLA_REVALIDATE_SECRET', 'paste-the-secret-here' );
 * Optional, if the site moves:
 *   define( 'RLA_REVALIDATE_URL', 'https://www.redlanternanalytica.com/api/revalidate' );
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

function rla_revalidate( array $body ) {
	if ( ! defined( 'RLA_REVALIDATE_SECRET' ) ) {
		return;
	}
	$url = defined( 'RLA_REVALIDATE_URL' ) ? RLA_REVALIDATE_URL : 'https://www.redlanternanalytica.com/api/revalidate';
	// Non-blocking: saving in WordPress never waits on the site.
	wp_remote_post(
		$url,
		array(
			'blocking' => false,
			'timeout'  => 3,
			'headers'  => array(
				'Content-Type'        => 'application/json',
				'x-revalidate-secret' => RLA_REVALIDATE_SECRET,
			),
			'body'     => wp_json_encode( $body ),
		)
	);
}

// Posts and pages: publish, update, unpublish and trash (trashing goes through wp_update_post).
add_action(
	'wp_after_insert_post',
	function ( $post_id, $post, $update, $post_before ) {
		if ( wp_is_post_revision( $post_id ) || wp_is_post_autosave( $post_id ) ) {
			return;
		}
		if ( ! in_array( $post->post_type, array( 'post', 'page' ), true ) ) {
			return;
		}
		$was_public = $post_before && 'publish' === $post_before->post_status;
		if ( 'publish' !== $post->post_status && ! $was_public ) {
			return; // drafts and private edits never reached the site
		}
		$body = array(
			'type' => $post->post_type,
			'slug' => $post->post_name,
		);
		if ( $post_before && $post_before->post_name && $post_before->post_name !== $post->post_name ) {
			$body['oldSlug'] = $post_before->post_name; // renamed or trashed (slug becomes *__trashed)
		}
		rla_revalidate( $body );
	},
	10,
	4
);

// Media: a new digest/tracker PDF or cover image appears without waiting.
foreach ( array( 'add_attachment', 'edit_attachment', 'delete_attachment' ) as $rla_hook ) {
	add_action(
		$rla_hook,
		function () {
			rla_revalidate( array( 'type' => 'media' ) );
		}
	);
}

// Categories: names and counts on listings.
foreach ( array( 'created_category', 'edited_category', 'delete_category' ) as $rla_hook ) {
	add_action(
		$rla_hook,
		function () {
			rla_revalidate( array( 'type' => 'category' ) );
		}
	);
}

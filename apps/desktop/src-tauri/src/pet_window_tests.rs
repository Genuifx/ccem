#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::super::*;
    use objc2_app_kit::NSWindowCollectionBehavior;

    #[test]
    fn pet_macos_collection_behavior_replaces_conflicting_defaults() {
        let behavior = pet_macos_collection_behavior(
            NSWindowCollectionBehavior::MoveToActiveSpace
                | NSWindowCollectionBehavior::Managed
                | NSWindowCollectionBehavior::Transient
                | NSWindowCollectionBehavior::ParticipatesInCycle
                | NSWindowCollectionBehavior::FullScreenPrimary
                | NSWindowCollectionBehavior::FullScreenNone
                | NSWindowCollectionBehavior::Primary
                | NSWindowCollectionBehavior::Auxiliary,
        );

        assert!(behavior.contains(NSWindowCollectionBehavior::CanJoinAllSpaces));
        assert!(behavior.contains(NSWindowCollectionBehavior::CanJoinAllApplications));
        assert!(behavior.contains(NSWindowCollectionBehavior::Stationary));
        assert!(behavior.contains(NSWindowCollectionBehavior::IgnoresCycle));
        assert!(behavior.contains(NSWindowCollectionBehavior::FullScreenAuxiliary));
        assert!(!behavior.contains(NSWindowCollectionBehavior::MoveToActiveSpace));
        assert!(!behavior.contains(NSWindowCollectionBehavior::Managed));
        assert!(!behavior.contains(NSWindowCollectionBehavior::Transient));
        assert!(!behavior.contains(NSWindowCollectionBehavior::ParticipatesInCycle));
        assert!(!behavior.contains(NSWindowCollectionBehavior::FullScreenPrimary));
        assert!(!behavior.contains(NSWindowCollectionBehavior::FullScreenNone));
        assert!(!behavior.contains(NSWindowCollectionBehavior::Primary));
        assert!(!behavior.contains(NSWindowCollectionBehavior::Auxiliary));
    }
}

#[cfg(test)]
mod size_tests {
    use super::super::*;

    #[test]
    fn pet_window_size_clamps_to_visible_content_bounds() {
        let tiny = pet_window_size(1.2, 2.8);
        assert_eq!(tiny.width, PET_WINDOW_INITIAL_WIDTH);
        assert_eq!(tiny.height, PET_WINDOW_INITIAL_HEIGHT);

        let content = pet_window_size(486.2, 351.1);
        assert_eq!(content.width, 487.0);
        assert_eq!(content.height, 352.0);

        let huge = pet_window_size(9999.0, f64::INFINITY);
        assert_eq!(huge.width, PET_WINDOW_MAX_WIDTH);
        assert_eq!(huge.height, PET_WINDOW_INITIAL_HEIGHT);
    }

    #[test]
    fn pet_window_position_preserves_bottom_right_anchor_after_manual_move() {
        let position =
            pet_window_position_preserving_anchor(100.0, 200.0, 486.0, 144.0, 520.0, 180.0);

        assert_eq!(position.x, 66.0);
        assert_eq!(position.y, 164.0);
    }

    #[test]
    fn monitor_bottom_right_position_uses_logical_coordinates_across_mixed_dpi() {
        let primary = monitor_bottom_right_position(
            tauri::PhysicalPosition::new(0, 0),
            tauri::PhysicalSize::new(3840, 2160),
            2.0,
            388.0,
            276.0,
        );
        assert_eq!(primary.x, 1504.0);
        assert_eq!(primary.y, 776.0);

        let secondary_1x = monitor_bottom_right_position(
            tauri::PhysicalPosition::new(-387, 1080),
            tauri::PhysicalSize::new(2560, 1440),
            1.0,
            388.0,
            276.0,
        );
        assert_eq!(secondary_1x.x, -387.0 + 2560.0 - 388.0 - 28.0);
        assert_eq!(secondary_1x.y, 1080.0 + 1440.0 - 276.0 - 28.0);

        let secondary_2x = monitor_bottom_right_position(
            tauri::PhysicalPosition::new(3840, 0),
            tauri::PhysicalSize::new(5120, 2880),
            2.0,
            276.0,
            276.0,
        );
        assert_eq!(secondary_2x.x, 1920.0 + 2560.0 - 276.0 - 28.0);
        assert_eq!(secondary_2x.y, 1440.0 - 276.0 - 28.0);
    }

    #[test]
    fn monitor_bottom_right_physical_position_stays_inside_mixed_dpi_windows_secondary_display() {
        // Primary 3840x2160 @2x, right secondary 1920x1080 @1x at physical (3840, 0).
        // Target logical size 276x276, margin 28 -> physical x = 3840 + 1920 - 276 - 28 = 5456.
        let right_1x = monitor_bottom_right_physical_position(
            tauri::PhysicalPosition::new(3840, 0),
            tauri::PhysicalSize::new(1920, 1080),
            1.0,
            276.0,
            276.0,
        );
        assert_eq!(right_1x.x, 5456);
        assert_eq!(right_1x.y, 776);

        // Primary 3840x2160 @2x at (0, 0), logical size 388x276 ->
        // physical x = 3840 - 776 - 56 = 3008, y = 2160 - 552 - 56 = 1552.
        let primary_2x = monitor_bottom_right_physical_position(
            tauri::PhysicalPosition::new(0, 0),
            tauri::PhysicalSize::new(3840, 2160),
            2.0,
            388.0,
            276.0,
        );
        assert_eq!(primary_2x.x, 3008);
        assert_eq!(primary_2x.y, 1552);

        // Clamp on 1x secondary keeps window within [3840, 5760 - 276].
        let clamped = clamp_physical_position_to_monitor(
            tauri::PhysicalPosition::new(10912, 9999),
            tauri::LogicalSize::new(276.0, 276.0),
            tauri::PhysicalPosition::new(3840, 0),
            tauri::PhysicalSize::new(1920, 1080),
            1.0,
        );
        assert_eq!(clamped.x, 3840 + 1920 - 276);
        assert_eq!(clamped.y, 1080 - 276);
    }

    #[test]
    fn clamp_position_to_monitor_keeps_resized_window_on_secondary_display() {
        let clamped = clamp_position_to_monitor(
            tauri::LogicalPosition::new(-500.0, 2400.0),
            tauri::LogicalSize::new(388.0, 276.0),
            tauri::PhysicalPosition::new(-387, 1080),
            tauri::PhysicalSize::new(2560, 1440),
            1.0,
        );
        assert_eq!(clamped.x, -387.0);
        assert_eq!(clamped.y, 1080.0 + 1440.0 - 276.0);
    }

    #[test]
    fn appkit_cursor_to_window_local_is_exact_across_mixed_dpi_displays() {
        let primary = appkit_cursor_to_window_local(1620.0, 120.0, 1504.0, 28.0, 276.0);
        assert_eq!(primary.x, 116.0);
        assert_eq!(primary.y, 184.0);

        let secondary = appkit_cursor_to_window_local(-100.0, -1000.0, -200.0, -1100.0, 276.0);
        assert_eq!(secondary.x, 100.0);
        assert_eq!(secondary.y, 176.0);
    }

    #[test]
    fn non_macos_cursor_to_window_local_uses_shared_physical_space_and_window_scale() {
        let secondary_1x = non_macos_cursor_to_window_local(4220.0, 280.0, 4100.0, 100.0, 1.0);
        assert_eq!(secondary_1x.x, 120.0);
        assert_eq!(secondary_1x.y, 180.0);

        let primary_2x = non_macos_cursor_to_window_local(3248.0, 1852.0, 3008.0, 1552.0, 2.0);
        assert_eq!(primary_2x.x, 120.0);
        assert_eq!(primary_2x.y, 150.0);
    }

    #[test]
    fn pet_recovery_policy_waits_for_page_load_and_retries_on_repeated_crash() {
        let mut policy = PetRecoveryPolicy::default();
        let t0 = Instant::now();

        assert_eq!(
            policy.on_terminated(true, 1, t0),
            Some(Duration::from_secs(1))
        );
        assert_eq!(policy.on_terminated(true, 1, t0), None);
        policy.mark_reload_dispatched(1, true);
        assert!(policy.needs_reload);
        assert!(policy.awaiting_page_load);

        assert_eq!(
            policy.on_terminated(true, 1, t0 + Duration::from_secs(2)),
            Some(Duration::from_secs(3))
        );
        policy.mark_reload_dispatched(1, true);
        policy.on_page_loaded();
        assert!(!policy.needs_reload);
        assert!(!policy.awaiting_page_load);

        assert_eq!(
            policy.on_terminated(true, 1, t0 + Duration::from_secs(6)),
            Some(Duration::from_secs(10))
        );
        policy.mark_reload_dispatched(1, false);
        assert!(policy.needs_reload);

        assert_eq!(
            policy.on_terminated(true, 1, t0 + Duration::from_secs(20)),
            None
        );
        assert!(policy.take_manual_reload(1));
        policy.on_page_loaded();
        assert!(!policy.take_manual_reload(1));

        assert_eq!(
            policy.on_terminated(false, 2, t0 + Duration::from_secs(25)),
            None
        );
        assert!(policy.take_manual_reload(3));
    }

    #[test]
    fn pet_recovery_policy_fast_disable_reenable_during_backoff_triggers_manual_reload() {
        let mut policy = PetRecoveryPolicy::default();
        let t0 = Instant::now();

        assert_eq!(
            policy.on_terminated(true, 1, t0),
            Some(Duration::from_secs(1))
        );
        assert_eq!(policy.in_flight_epoch, Some(1));

        policy.cancel_in_flight();
        assert!(policy.needs_reload);
        assert_eq!(policy.in_flight_epoch, None);

        assert!(policy.take_manual_reload(3));
        assert!(policy.awaiting_page_load);

        policy.mark_reload_dispatched(1, false);
        assert!(policy.needs_reload);
        assert!(policy.awaiting_page_load);

        policy.on_page_loaded();
        assert!(!policy.needs_reload);
        assert!(!policy.awaiting_page_load);
    }

    #[test]
    fn pet_visibility_epoch_invalidates_stale_recovery_guard() {
        PET_ENABLED.store(true, Ordering::SeqCst);
        let epoch = PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst) + 1;
        assert!(is_pet_epoch_active(Some(epoch)));

        PET_ENABLED.store(false, Ordering::SeqCst);
        PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst);
        assert!(!is_pet_epoch_active(Some(epoch)));

        PET_ENABLED.store(true, Ordering::SeqCst);
        PET_VISIBILITY_EPOCH.fetch_add(1, Ordering::SeqCst);
        assert!(!is_pet_epoch_active(Some(epoch)));

        PET_ENABLED.store(false, Ordering::SeqCst);
    }

    #[test]
    fn appkit_content_rect_to_quartz_and_hit_test_reject_transparent_margins_and_clipped_dismiss() {
        let primary_quartz = appkit_content_rect_to_quartz(1504.0, 28.0, 388.0, 276.0, 1080.0);
        assert_eq!(primary_quartz.left, 1504.0);
        assert_eq!(primary_quartz.top, 776.0);
        assert_eq!(primary_quartz.right, 1892.0);
        assert_eq!(primary_quartz.bottom, 1052.0);

        let secondary_quartz = appkit_content_rect_to_quartz(1757.0, -1412.0, 388.0, 276.0, 1080.0);
        assert_eq!(secondary_quartz.left, 1757.0);
        assert_eq!(secondary_quartz.top, 2216.0);

        // Close button is hidden by default (`opacity-0 pointer-events-none`) and clipped
        // to its `overflow-hidden` bubble container (`left: 12, top: 132`), so dismiss_rects
        // never exposes transparent overhang pixels outside the bubble.
        let regions = PetHitRegions {
            cat_rect: Some(PetHitRect {
                left: 200.0,
                right: 286.0,
                top: 142.36,
                bottom: 250.36,
            }),
            bubble_rects: vec![PetHitRect {
                left: 12.0,
                right: 196.0,
                top: 132.0,
                bottom: 168.0,
            }],
            dismiss_rects: vec![],
        };

        // Transparent pixel above bubble -> click-through
        assert_eq!(
            hit_test_pet_overlay_regions(
                Some(PetCursorLocalPosition { x: 30.0, y: 128.0 }),
                &regions,
                false,
            ),
            PetHitTestOutcome {
                hovering_cat: false,
                hovering_interactive: false,
            }
        );
        // Transparent clipped overhang at (10, 130) outside overflow-hidden bubble -> click-through
        assert_eq!(
            hit_test_pet_overlay_regions(
                Some(PetCursorLocalPosition { x: 10.0, y: 130.0 }),
                &regions,
                false,
            ),
            PetHitTestOutcome {
                hovering_cat: false,
                hovering_interactive: false,
            }
        );
        // Corner of cat bounding box outside rounded ellipse -> click-through
        assert_eq!(
            hit_test_pet_overlay_regions(
                Some(PetCursorLocalPosition { x: 201.0, y: 145.0 }),
                &regions,
                false,
            ),
            PetHitTestOutcome {
                hovering_cat: false,
                hovering_interactive: false,
            }
        );
        // Inside cat ellipse -> hovering_cat & interactive
        assert_eq!(
            hit_test_pet_overlay_regions(
                Some(PetCursorLocalPosition { x: 243.0, y: 196.0 }),
                &regions,
                false,
            ),
            PetHitTestOutcome {
                hovering_cat: true,
                hovering_interactive: true,
            }
        );
        // Inside bubble -> interactive only
        assert_eq!(
            hit_test_pet_overlay_regions(
                Some(PetCursorLocalPosition { x: 100.0, y: 150.0 }),
                &regions,
                false,
            ),
            PetHitTestOutcome {
                hovering_cat: false,
                hovering_interactive: true,
            }
        );
    }

    #[test]
    fn classify_pet_window_moved_separates_programmatic_moves_from_user_drags() {
        let t0 = Instant::now();
        let before = Some(PetHitRect {
            left: 1504.0,
            right: 1892.0,
            top: 776.0,
            bottom: 1052.0,
        });
        let moved_secondary = Some(PetHitRect {
            left: 200.0,
            right: 588.0,
            top: 1300.0,
            bottom: 1576.0,
        });
        let tiny_jitter = Some(PetHitRect {
            left: 1505.0,
            right: 1893.0,
            top: 776.0,
            bottom: 1052.0,
        });

        // Programmatic move within suppression window MUST NOT mark PET_USER_MOVED.
        assert!(!classify_pet_window_moved(
            before,
            moved_secondary,
            Some(ProgrammaticMoveWindow {
                expires_at: t0 + Duration::from_millis(500),
            }),
            t0,
        ));
        // Sub-2pt jitter MUST NOT mark PET_USER_MOVED.
        assert!(!classify_pet_window_moved(before, tiny_jitter, None, t0));
        // Genuine user drag outside programmatic window MUST mark PET_USER_MOVED.
        assert!(classify_pet_window_moved(before, moved_secondary, None, t0));
    }

    #[test]
    fn drag_session_ignores_programmatic_bubble_expansion_shift() {
        let t0 = Instant::now();
        // Idle 276x276 cat at (1616, 776) -> right edge 1892.
        let idle_frame = PetHitRect {
            left: 1616.0,
            right: 1892.0,
            top: 776.0,
            bottom: 1052.0,
        };
        // Bubble arrives -> expands leftwards to 388x276 at (1504, 776) (dx = -112pt, right edge unchanged).
        let expanded_frame = PetHitRect {
            left: 1504.0,
            right: 1892.0,
            top: 776.0,
            bottom: 1052.0,
        };

        let mut session = PetDragSession {
            session_id: 1,
            start_frame: Some(idle_frame),
            started_at: t0,
            epoch: 1,
        };
        // Programmatic shift deduction keeps net user displacement at 0pt -> NOT a user drag!
        adjust_drag_start_for_programmatic_shift(
            &mut session,
            expanded_frame.left - idle_frame.left,
            expanded_frame.top - idle_frame.top,
        );
        assert!(!did_frame_move(
            session.start_frame,
            Some(expanded_frame),
            PET_DRAG_MOVE_THRESHOLD_PT,
        ));

        // Real user drag of +200pt after programmatic expansion IS still detected.
        let dragged_frame = PetHitRect {
            left: expanded_frame.left - 200.0,
            right: expanded_frame.right - 200.0,
            top: expanded_frame.top - 50.0,
            bottom: expanded_frame.bottom - 50.0,
        };
        assert!(did_frame_move(
            session.start_frame,
            Some(dragged_frame),
            PET_DRAG_MOVE_THRESHOLD_PT,
        ));
    }

    #[test]
    fn drag_coordinator_atomically_hands_off_deferred_resize_and_drops_stale_epoch() {
        let t0 = Instant::now();
        let idle_frame = PetHitRect {
            left: 1616.0,
            right: 1892.0,
            top: 776.0,
            bottom: 1052.0,
        };
        let dragged_frame = PetHitRect {
            left: 300.0,
            right: 576.0,
            top: 1200.0,
            bottom: 1476.0,
        };

        let mut coordinator = PetDragCoordinator::default();
        // Not dragging -> resize runs immediately (not deferred).
        assert!(!coordinator.defer_resize_if_dragging(388.0, 276.0, Some(false), 1, 1));

        // Start drag on epoch 1 -> subsequent bubble resizes are deferred with epoch 1 & seq.
        assert!(!coordinator.start_drag(Some(idle_frame), 1, t0));
        assert!(coordinator.is_dragging());
        assert!(coordinator.defer_resize_if_dragging(388.0, 276.0, Some(false), 1, 2));
        // Latest deferred resize overwrites earlier pending resize atomically with newer seq 3.
        assert!(coordinator.defer_resize_if_dragging(276.0, 276.0, Some(false), 1, 3));

        // Complete drag on same epoch 1 with zero user movement -> user_moved=false, flushes latest pending resize.
        let session_id = coordinator.active_session_info().map(|(id, _)| id);
        let outcome = coordinator.complete_drag(session_id, Some(idle_frame), 1, true);
        assert!(outcome.completed);
        assert!(!coordinator.is_dragging());
        assert!(!outcome.user_moved);
        assert_eq!(
            outcome.flush_resize,
            Some(PendingPetResize {
                width: 276.0,
                height: 276.0,
                preserve_position: Some(false),
                epoch: 1,
                seq: 3,
            })
        );

        // Same-epoch resize_seq fencing: if a newer resize (seq=4) arrived after complete_drag
        // popped seq=3, seq=3 MUST be rejected as stale!
        assert!(should_apply_pet_resize(true, 1, 1, 3, 3));
        assert!(!should_apply_pet_resize(true, 1, 1, 4, 3));
        assert!(!should_apply_pet_resize(true, 2, 1, 3, 3));
        assert!(!should_apply_pet_resize(false, 1, 1, 3, 3));

        // Stale-epoch handoff: drag + deferred resize started on epoch 1, then rapid
        // disable -> re-enable bumps epoch to 3 -> stale pending resize MUST be dropped!
        assert!(!coordinator.start_drag(Some(idle_frame), 1, t0));
        assert!(coordinator.defer_resize_if_dragging(388.0, 276.0, Some(false), 1, 5));
        let stale_id = coordinator.active_session_info().map(|(id, _)| id);
        let stale = coordinator.complete_drag(stale_id, Some(dragged_frame), 3, true);
        assert!(stale.completed);
        assert!(!stale.user_moved);
        assert_eq!(stale.flush_resize, None);

        // Back-to-back drags (<80ms apart before monitor settles drag #1):
        // Drag #1 starts at idle_frame, moves to dragged_frame, then Drag #2 immediately starts at
        // dragged_frame before complete_drag ran -> start_drag MUST settle Drag #1 as moved=true!
        assert!(!coordinator.start_drag(Some(idle_frame), 3, t0));
        assert!(coordinator.start_drag(Some(dragged_frame), 3, t0 + Duration::from_millis(30)));
        // Drag #2 ends in place at dragged_frame -> returns false for Drag #2 itself (Drag #1 already settled).
        let second_id = coordinator.active_session_info().map(|(id, _)| id);
        let after_second = coordinator.complete_drag(second_id, Some(dragged_frame), 3, true);
        assert!(after_second.completed);
        assert!(!after_second.user_moved);

        // Interleaved stale release callback:
        // Thread A observes drag #1 release and captures session_1 BEFORE reading window frame;
        // Thread B starts drag #2 (session_2) and defers a resize while Thread A is still in-flight;
        // Thread A then calls complete_drag(Some(session_1), ...) -> MUST be a complete no-op:
        // drag #2 stays active and its pending resize stays intact until session_2 finishes!
        assert!(!coordinator.start_drag(Some(idle_frame), 3, t0));
        let (session_1, _) = coordinator.active_session_info().expect("drag #1 active");
        assert!(coordinator.start_drag(Some(dragged_frame), 3, t0 + Duration::from_millis(25)));
        let (session_2, _) = coordinator.active_session_info().expect("drag #2 active");
        assert_ne!(session_1, session_2);
        assert!(coordinator.defer_resize_if_dragging(388.0, 276.0, Some(true), 3, 20));
        let stale_finish = coordinator.complete_drag(Some(session_1), Some(dragged_frame), 3, true);
        assert!(!stale_finish.completed);
        assert!(!stale_finish.user_moved);
        assert_eq!(stale_finish.flush_resize, None);
        assert!(coordinator.is_dragging());
        assert_eq!(
            coordinator.active_session_info().map(|(id, _)| id),
            Some(session_2)
        );
        // Only completing session_2 actually exits drag #2 and flushes its deferred resize.
        let drag2_moved_frame = PetHitRect {
            left: dragged_frame.left + 80.0,
            right: dragged_frame.right + 80.0,
            top: dragged_frame.top,
            bottom: dragged_frame.bottom,
        };
        let valid_finish =
            coordinator.complete_drag(Some(session_2), Some(drag2_moved_frame), 3, true);
        assert!(valid_finish.completed);
        assert!(valid_finish.user_moved);
        assert!(!coordinator.is_dragging());
        assert_eq!(
            valid_finish.flush_resize,
            Some(PendingPetResize {
                width: 388.0,
                height: 276.0,
                preserve_position: Some(true),
                epoch: 3,
                seq: 20,
            })
        );

        // Out-of-order concurrent defer_resize_if_dragging with older seq MUST NOT overwrite newer seq.
        assert!(!coordinator.start_drag(Some(idle_frame), 3, t0));
        assert!(coordinator.defer_resize_if_dragging(276.0, 276.0, Some(false), 3, 10));
        assert!(coordinator.defer_resize_if_dragging(388.0, 276.0, Some(false), 3, 9));
        let ordered_id = coordinator.active_session_info().map(|(id, _)| id);
        let ordered_flush = coordinator.complete_drag(ordered_id, Some(idle_frame), 3, true);
        assert!(ordered_flush.completed);
        assert_eq!(
            ordered_flush.flush_resize,
            Some(PendingPetResize {
                width: 276.0,
                height: 276.0,
                preserve_position: Some(false),
                epoch: 3,
                seq: 10,
            })
        );

        // Two consecutive click-in-place presses (<80ms apart) MUST NOT report moved.
        assert!(!coordinator.start_drag(Some(idle_frame), 3, t0));
        assert!(!coordinator.start_drag(Some(idle_frame), 3, t0 + Duration::from_millis(30)));
        let click_id = coordinator.active_session_info().map(|(id, _)| id);
        assert!(!coordinator.complete_drag(click_id, Some(idle_frame), 3, true).user_moved);

        // Transient None frame on rapid second press preserves first baseline so subsequent release still detects move.
        assert!(!coordinator.start_drag(Some(idle_frame), 3, t0));
        assert!(!coordinator.start_drag(None, 3, t0 + Duration::from_millis(20)));
        let transient_id = coordinator.active_session_info().map(|(id, _)| id);
        assert!(coordinator.complete_drag(transient_id, Some(dragged_frame), 3, true).user_moved);

        // cancel_all() on disable clears active drag and pending resize cleanly.
        assert!(!coordinator.start_drag(Some(idle_frame), 3, t0));
        assert!(coordinator.defer_resize_if_dragging(388.0, 276.0, Some(false), 3, 6));
        let cancelled_id = coordinator.active_session_info().map(|(id, _)| id);
        coordinator.cancel_all();
        assert!(!coordinator.is_dragging());
        let after_cancel = coordinator.complete_drag(cancelled_id, Some(dragged_frame), 3, true);
        assert!(!after_cancel.completed);
        assert!(!after_cancel.user_moved);
        assert_eq!(after_cancel.flush_resize, None);
    }

    #[test]
    fn macos_drag_finishes_only_when_left_button_releases_and_monitor_exit_is_race_free() {
        assert!(!should_finish_macos_drag(true, Duration::from_millis(50)));
        assert!(!should_finish_macos_drag(true, Duration::from_secs(5)));
        assert!(should_finish_macos_drag(false, Duration::from_millis(10)));

        // Concurrent re-enable right as monitor prepares to exit keeps running=true.
        let mut running = true;
        assert!(!try_exit_hit_test_monitor(&mut running, true));
        assert!(running);

        // When still disabled, monitor atomically clears running=false and exits.
        assert!(try_exit_hit_test_monitor(&mut running, false));
        assert!(!running);
    }

    #[test]
    fn run_cancellable_main_action_skips_execution_after_timeout_cancel() {
        let cancelled = AtomicBool::new(false);
        let ran = AtomicBool::new(false);

        let ok = run_cancellable_main_action(&cancelled, || {
            ran.store(true, Ordering::SeqCst);
            Ok(42)
        });
        assert_eq!(ok, Some(Ok(42)));
        assert!(ran.load(Ordering::SeqCst));

        cancelled.store(true, Ordering::SeqCst);
        let ran_after_cancel = AtomicBool::new(false);
        let skipped = run_cancellable_main_action(&cancelled, || {
            ran_after_cancel.store(true, Ordering::SeqCst);
            Ok(99)
        });
        assert_eq!(skipped, None);
        assert!(!ran_after_cancel.load(Ordering::SeqCst));
    }
}

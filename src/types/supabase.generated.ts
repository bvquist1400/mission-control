export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "14.1"
  }
  public: {
    Tables: {
      brief_items: {
        Row: {
          acted_at: string | null
          brief_id: string
          choice: string | null
          created_at: string
          created_task_id: string | null
          dismissed_note: string | null
          dismissed_reason: string | null
          id: string
          item_key: string
          kind: string
          n: number
          payload: NonNullable<Json>
          prior_due: Json | null
          source: NonNullable<Json>
          state: string
          task_ids: string[]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          acted_at?: string | null
          brief_id: string
          choice?: string | null
          created_at?: string
          created_task_id?: string | null
          dismissed_note?: string | null
          dismissed_reason?: string | null
          id?: string
          item_key: string
          kind: string
          n: number
          payload?: NonNullable<Json>
          prior_due?: Json | null
          source?: NonNullable<Json>
          state?: string
          task_ids?: string[]
          updated_at?: string
          user_id: string
        }
        Update: {
          acted_at?: string | null
          brief_id?: string
          choice?: string | null
          created_at?: string
          created_task_id?: string | null
          dismissed_note?: string | null
          dismissed_reason?: string | null
          id?: string
          item_key?: string
          kind?: string
          n?: number
          payload?: NonNullable<Json>
          prior_due?: Json | null
          source?: NonNullable<Json>
          state?: string
          task_ids?: string[]
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "brief_items_brief_user_fkey"
            columns: ["brief_id", "user_id"]
            isOneToOne: false
            referencedRelation: "briefs"
            referencedColumns: ["id", "user_id"]
          },
          {
            foreignKeyName: "brief_items_created_task_id_fkey"
            columns: ["created_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      brief_revisions: {
        Row: {
          brief_id: string
          content: NonNullable<Json>
          covered_meeting_ids: string[]
          created_at: string
          id: string
          reason: string | null
          replaced_at: string
          saved_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          brief_id: string
          content: NonNullable<Json>
          covered_meeting_ids?: string[]
          created_at?: string
          id?: string
          reason?: string | null
          replaced_at?: string
          saved_at: string
          user_id: string
        }
        Update: {
          brief_id?: string
          content?: NonNullable<Json>
          covered_meeting_ids?: string[]
          created_at?: string
          id?: string
          reason?: string | null
          replaced_at?: string
          saved_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "brief_revisions_brief_user_fkey"
            columns: ["brief_id", "user_id"]
            isOneToOne: false
            referencedRelation: "briefs"
            referencedColumns: ["id", "user_id"]
          },
        ]
      }
      briefing_review_snapshots: {
        Row: {
          anchor_date: string
          created_at: string
          id: string
          payload: NonNullable<Json>
          period_end: string
          period_start: string
          review_type: string
          source: string
          summary: string
          title: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          anchor_date: string
          created_at?: string
          id?: string
          payload?: NonNullable<Json>
          period_end: string
          period_start: string
          review_type: string
          source?: string
          summary?: string
          title?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          anchor_date?: string
          created_at?: string
          id?: string
          payload?: NonNullable<Json>
          period_end?: string
          period_start?: string
          review_type?: string
          source?: string
          summary?: string
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      briefs: {
        Row: {
          brief_date: string
          code: string
          content: NonNullable<Json>
          covered_meeting_ids: string[]
          created_at: string
          edition: string
          id: string
          notified_at: string | null
          notify_error: string | null
          notify_sent_at: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          brief_date: string
          code: string
          content?: NonNullable<Json>
          covered_meeting_ids?: string[]
          created_at?: string
          edition: string
          id?: string
          notified_at?: string | null
          notify_error?: string | null
          notify_sent_at?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          brief_date?: string
          code?: string
          content?: NonNullable<Json>
          covered_meeting_ids?: string[]
          created_at?: string
          edition?: string
          id?: string
          notified_at?: string | null
          notify_error?: string | null
          notify_sent_at?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      calendar_event_context: {
        Row: {
          created_at: string
          external_event_id: string
          id: string
          meeting_context: string
          source: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          external_event_id: string
          id?: string
          meeting_context: string
          source: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          external_event_id?: string
          id?: string
          meeting_context?: string
          source?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      calendar_events: {
        Row: {
          body_scrubbed: string | null
          body_scrubbed_preview: string | null
          content_hash: string
          created_at: string
          end_at: string
          external_event_id: string
          id: string
          ingested_at: string
          is_all_day: boolean
          organizer_display: string | null
          source: string
          start_at: string
          title: string
          updated_at: string
          user_id: string
          with_display: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          body_scrubbed?: string | null
          body_scrubbed_preview?: string | null
          content_hash: string
          created_at?: string
          end_at: string
          external_event_id: string
          id?: string
          ingested_at?: string
          is_all_day?: boolean
          organizer_display?: string | null
          source: string
          start_at: string
          title: string
          updated_at?: string
          user_id: string
          with_display?: NonNullable<Json>
        }
        Update: {
          body_scrubbed?: string | null
          body_scrubbed_preview?: string | null
          content_hash?: string
          created_at?: string
          end_at?: string
          external_event_id?: string
          id?: string
          ingested_at?: string
          is_all_day?: boolean
          organizer_display?: string | null
          source?: string
          start_at?: string
          title?: string
          updated_at?: string
          user_id?: string
          with_display?: NonNullable<Json>
        }
        Relationships: []
      }
      calendar_snapshots: {
        Row: {
          captured_at: string
          id: string
          payload_min: NonNullable<Json>
          range_end: string
          range_start: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          captured_at?: string
          id?: string
          payload_min?: NonNullable<Json>
          range_end: string
          range_start: string
          user_id: string
        }
        Update: {
          captured_at?: string
          id?: string
          payload_min?: NonNullable<Json>
          range_end?: string
          range_start?: string
          user_id?: string
        }
        Relationships: []
      }
      commitments: {
        Row: {
          created_at: string
          direction: Database["public"]["Enums"]["commitment_direction"]
          done_at: string | null
          due_at: string | null
          id: string
          notes: string | null
          stakeholder_id: string
          status: Database["public"]["Enums"]["commitment_status"]
          task_id: string | null
          title: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          direction?: Database["public"]["Enums"]["commitment_direction"]
          done_at?: string | null
          due_at?: string | null
          id?: string
          notes?: string | null
          stakeholder_id: string
          status?: Database["public"]["Enums"]["commitment_status"]
          task_id?: string | null
          title: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          direction?: Database["public"]["Enums"]["commitment_direction"]
          done_at?: string | null
          due_at?: string | null
          id?: string
          notes?: string | null
          stakeholder_id?: string
          status?: Database["public"]["Enums"]["commitment_status"]
          task_id?: string | null
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "commitments_stakeholder_id_fkey"
            columns: ["stakeholder_id"]
            isOneToOne: false
            referencedRelation: "stakeholders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "commitments_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_conversions: {
        Row: {
          change_id: string | null
          check_item: Json | null
          created_at: string
          first_row: number | null
          id: string
          moved_notes: NonNullable<Json>
          numbering_set: NonNullable<Json>
          old_estimate: number
          part_id: string
          prefix_segment_id: string | null
          project_id: string
          removed_rows: NonNullable<Json>
          section_name: string | null
          segment_id: string
          switch_back_change_id: string | null
          switched_back_at: string | null
          user_id: string
          words: string | null
        }
        ComputedFields: never
        Insert: {
          change_id?: string | null
          check_item?: Json | null
          created_at?: string
          first_row?: number | null
          id?: string
          moved_notes?: NonNullable<Json>
          numbering_set?: NonNullable<Json>
          old_estimate?: number
          part_id: string
          prefix_segment_id?: string | null
          project_id: string
          removed_rows?: NonNullable<Json>
          section_name?: string | null
          segment_id: string
          switch_back_change_id?: string | null
          switched_back_at?: string | null
          user_id: string
          words?: string | null
        }
        Update: {
          change_id?: string | null
          check_item?: Json | null
          created_at?: string
          first_row?: number | null
          id?: string
          moved_notes?: NonNullable<Json>
          numbering_set?: NonNullable<Json>
          old_estimate?: number
          part_id?: string
          prefix_segment_id?: string | null
          project_id?: string
          removed_rows?: NonNullable<Json>
          section_name?: string | null
          segment_id?: string
          switch_back_change_id?: string | null
          switched_back_at?: string | null
          user_id?: string
          words?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "craft_conversions_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_counter_changes: {
        Row: {
          after_fingerprint: string
          check_item: Json | null
          client_key: string | null
          correction: boolean
          created_at: string
          details: Json | null
          id: string
          kind: string
          numbers: Json | null
          part_id: string | null
          part_ids: string[]
          preview_fingerprint: string
          project_id: string
          relabels: Json | null
          removed_rows: Json | null
          screen_position: Json | null
          section_key: string | null
          section_name: string | null
          segment_id: string | null
          task_id: string | null
          ticked_ids: string[] | null
          undone_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          after_fingerprint: string
          check_item?: Json | null
          client_key?: string | null
          correction?: boolean
          created_at?: string
          details?: Json | null
          id?: string
          kind: string
          numbers?: Json | null
          part_id?: string | null
          part_ids?: string[]
          preview_fingerprint: string
          project_id: string
          relabels?: Json | null
          removed_rows?: Json | null
          screen_position?: Json | null
          section_key?: string | null
          section_name?: string | null
          segment_id?: string | null
          task_id?: string | null
          ticked_ids?: string[] | null
          undone_at?: string | null
          user_id: string
        }
        Update: {
          after_fingerprint?: string
          check_item?: Json | null
          client_key?: string | null
          correction?: boolean
          created_at?: string
          details?: Json | null
          id?: string
          kind?: string
          numbers?: Json | null
          part_id?: string | null
          part_ids?: string[]
          preview_fingerprint?: string
          project_id?: string
          relabels?: Json | null
          removed_rows?: Json | null
          screen_position?: Json | null
          section_key?: string | null
          section_name?: string | null
          segment_id?: string | null
          task_id?: string | null
          ticked_ids?: string[] | null
          undone_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_counter_changes_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_frogs: {
        Row: {
          created_at: string
          from_row: number
          id: string
          idempotency_key: string | null
          note: string | null
          part_id: string
          session_ids: string[]
          to_row: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          from_row: number
          id?: string
          idempotency_key?: string | null
          note?: string | null
          part_id: string
          session_ids?: string[]
          to_row: number
          user_id: string
        }
        Update: {
          created_at?: string
          from_row?: number
          id?: string
          idempotency_key?: string | null
          note?: string | null
          part_id?: string
          session_ids?: string[]
          to_row?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_frogs_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "craft_parts"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_gear_commits: {
        Row: {
          base_rev: number
          created_at: string
          id: number
          project_id: string
          token: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          base_rev: number
          created_at?: string
          id?: number
          project_id: string
          token: string
          user_id: string
        }
        Update: {
          base_rev?: number
          created_at?: string
          id?: number
          project_id?: string
          token?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_gear_commits_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_instructions: {
        Row: {
          created_at: string
          every_rows: number | null
          from_row: number
          id: string
          kind: string
          link_id: string | null
          page: number | null
          part_id: string
          text: string
          to_row: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          every_rows?: number | null
          from_row: number
          id?: string
          kind: string
          link_id?: string | null
          page?: number | null
          part_id: string
          text: string
          to_row: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          every_rows?: number | null
          from_row?: number
          id?: string
          kind?: string
          link_id?: string | null
          page?: number | null
          part_id?: string
          text?: string
          to_row?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_instructions_link_id_fkey"
            columns: ["link_id"]
            isOneToOne: false
            referencedRelation: "craft_links"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_instructions_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "craft_parts"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_links: {
        Row: {
          created_at: string
          id: string
          kind: string
          page: number | null
          part_id: string | null
          project_id: string
          segment_id: string | null
          sort_order: number
          start_seconds: number | null
          title: string
          updated_at: string
          url: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          kind: string
          page?: number | null
          part_id?: string | null
          project_id: string
          segment_id?: string | null
          sort_order?: number
          start_seconds?: number | null
          title: string
          updated_at?: string
          url: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          page?: number | null
          part_id?: string | null
          project_id?: string
          segment_id?: string | null
          sort_order?: number
          start_seconds?: number | null
          title?: string
          updated_at?: string
          url?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_links_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "craft_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_links_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_links_segment_id_fkey"
            columns: ["segment_id"]
            isOneToOne: false
            referencedRelation: "craft_segments"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_notes: {
        Row: {
          created_at: string
          id: string
          part_id: string | null
          project_id: string
          row: number | null
          session_id: string | null
          text: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          part_id?: string | null
          project_id: string
          row?: number | null
          session_id?: string | null
          text: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          part_id?: string | null
          project_id?: string
          row?: number | null
          session_id?: string | null
          text?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_notes_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "craft_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_notes_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_notes_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "work_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_parts: {
        Row: {
          created_at: string
          id: string
          name: string
          project_id: string
          quarter: number
          quarter_row: number | null
          quarters: boolean
          ridges: boolean
          row_numbering: string | null
          row_word: string
          sort_order: number
          stitch_count: number | null
          total_rows: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          project_id: string
          quarter?: number
          quarter_row?: number | null
          quarters?: boolean
          ridges?: boolean
          row_numbering?: string | null
          row_word?: string
          sort_order?: number
          stitch_count?: number | null
          total_rows: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          project_id?: string
          quarter?: number
          quarter_row?: number | null
          quarters?: boolean
          ridges?: boolean
          row_numbering?: string | null
          row_word?: string
          sort_order?: number
          stitch_count?: number | null
          total_rows?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_parts_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_projects: {
        Row: {
          active_part_id: string | null
          break_minutes: number | null
          craft: string
          created_at: string
          gear: string | null
          project_id: string
          row_gauge: number | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active_part_id?: string | null
          break_minutes?: number | null
          craft: string
          created_at?: string
          gear?: string | null
          project_id: string
          row_gauge?: number | null
          updated_at?: string
          user_id: string
        }
        Update: {
          active_part_id?: string | null
          break_minutes?: number | null
          craft?: string
          created_at?: string
          gear?: string | null
          project_id?: string
          row_gauge?: number | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_projects_active_part_id_fkey"
            columns: ["active_part_id"]
            isOneToOne: false
            referencedRelation: "craft_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_projects_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: true
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_ravelry_claims: {
        Row: {
          ravelry_id: number
          token: string
          until: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          ravelry_id: number
          token: string
          until: string
          user_id: string
        }
        Update: {
          ravelry_id?: number
          token?: string
          until?: string
          user_id?: string
        }
        Relationships: []
      }
      craft_ravelry_sync: {
        Row: {
          accept: Json | null
          answer: Json | null
          created_at: string
          detail: Json | null
          edited_at: string
          field: string
          next_try_at: string | null
          note_ids: string[]
          project_id: string
          ravelry_id: number
          rev: number
          seen: Json | null
          sending: Json | null
          sent: Json | null
          state: string
          tries: number
          updated_at: string
          user_id: string
          warning: Json | null
          was: Json | null
        }
        ComputedFields: never
        Insert: {
          accept?: Json | null
          answer?: Json | null
          created_at?: string
          detail?: Json | null
          edited_at?: string
          field: string
          next_try_at?: string | null
          note_ids?: string[]
          project_id: string
          ravelry_id: number
          rev?: number
          seen?: Json | null
          sending?: Json | null
          sent?: Json | null
          state?: string
          tries?: number
          updated_at?: string
          user_id: string
          warning?: Json | null
          was?: Json | null
        }
        Update: {
          accept?: Json | null
          answer?: Json | null
          created_at?: string
          detail?: Json | null
          edited_at?: string
          field?: string
          next_try_at?: string | null
          note_ids?: string[]
          project_id?: string
          ravelry_id?: number
          rev?: number
          seen?: Json | null
          sending?: Json | null
          sent?: Json | null
          state?: string
          tries?: number
          updated_at?: string
          user_id?: string
          warning?: Json | null
          was?: Json | null
        }
        Relationships: [
          {
            foreignKeyName: "craft_ravelry_sync_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "craft_projects"
            referencedColumns: ["project_id"]
          },
        ]
      }
      craft_repeat_lines: {
        Row: {
          created_at: string
          id: string
          line: number
          segment_id: string
          stitch_change: number
          stitch_type: string | null
          user_id: string
          words: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          line: number
          segment_id: string
          stitch_change?: number
          stitch_type?: string | null
          user_id: string
          words: string
        }
        Update: {
          created_at?: string
          id?: string
          line?: number
          segment_id?: string
          stitch_change?: number
          stitch_type?: string | null
          user_id?: string
          words?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_repeat_lines_segment_id_fkey"
            columns: ["segment_id"]
            isOneToOne: false
            referencedRelation: "craft_segments"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_section_starts: {
        Row: {
          first_item_id: string | null
          first_row: number | null
          id: string
          numbering: string
          part_id: string
          project_id: string
          recorded_at: string
          rule: string
          segment_id: string | null
          start_number: number
          task_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          first_item_id?: string | null
          first_row?: number | null
          id?: string
          numbering?: string
          part_id: string
          project_id: string
          recorded_at?: string
          rule: string
          segment_id?: string | null
          start_number: number
          task_id?: string | null
          user_id: string
        }
        Update: {
          first_item_id?: string | null
          first_row?: number | null
          id?: string
          numbering?: string
          part_id?: string
          project_id?: string
          recorded_at?: string
          rule?: string
          segment_id?: string | null
          start_number?: number
          task_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_section_starts_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_segments: {
        Row: {
          close_check: boolean
          created_at: string
          estimate_repeats: number | null
          flat: boolean
          from_row: number
          id: string
          kind: string
          match_segment_id: string | null
          measure_amount: number | null
          measure_text: string | null
          measure_unit: string | null
          name: string
          part_id: string
          reached_at: string | null
          reached_count: number | null
          repeat_rows: number
          row_word: string | null
          sort_order: number
          start_side: string | null
          start_stitches: number | null
          task_id: string | null
          to_row: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          close_check?: boolean
          created_at?: string
          estimate_repeats?: number | null
          flat: boolean
          from_row: number
          id?: string
          kind?: string
          match_segment_id?: string | null
          measure_amount?: number | null
          measure_text?: string | null
          measure_unit?: string | null
          name: string
          part_id: string
          reached_at?: string | null
          reached_count?: number | null
          repeat_rows?: number
          row_word?: string | null
          sort_order?: number
          start_side?: string | null
          start_stitches?: number | null
          task_id?: string | null
          to_row: number
          updated_at?: string
          user_id: string
        }
        Update: {
          close_check?: boolean
          created_at?: string
          estimate_repeats?: number | null
          flat?: boolean
          from_row?: number
          id?: string
          kind?: string
          match_segment_id?: string | null
          measure_amount?: number | null
          measure_text?: string | null
          measure_unit?: string | null
          name?: string
          part_id?: string
          reached_at?: string | null
          reached_count?: number | null
          repeat_rows?: number
          row_word?: string | null
          sort_order?: number
          start_side?: string | null
          start_stitches?: number | null
          task_id?: string | null
          to_row?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_segments_match_segment_id_fkey"
            columns: ["match_segment_id"]
            isOneToOne: false
            referencedRelation: "craft_segments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_segments_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "craft_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_segments_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_shaping_steps: {
        Row: {
          created_at: string
          every_rows: number
          first_at: number | null
          id: string
          segment_id: string
          step: number
          stitch_change: number
          times: number
          user_id: string
          words: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          every_rows: number
          first_at?: number | null
          id?: string
          segment_id: string
          step: number
          stitch_change?: number
          times: number
          user_id: string
          words?: string | null
        }
        Update: {
          created_at?: string
          every_rows?: number
          first_at?: number | null
          id?: string
          segment_id?: string
          step?: number
          stitch_change?: number
          times?: number
          user_id?: string
          words?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "craft_shaping_steps_segment_id_fkey"
            columns: ["segment_id"]
            isOneToOne: false
            referencedRelation: "craft_segments"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_sitting_details: {
        Row: {
          adjust_minutes: number
          created_at: string
          cut_minutes: number | null
          ended_by: string | null
          from_quarter: number
          from_row: number
          in_progress_row: number | null
          part_id: string | null
          session_id: string
          to_quarter: number
          to_row: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          adjust_minutes?: number
          created_at?: string
          cut_minutes?: number | null
          ended_by?: string | null
          from_quarter?: number
          from_row: number
          in_progress_row?: number | null
          part_id?: string | null
          session_id: string
          to_quarter?: number
          to_row: number
          updated_at?: string
          user_id: string
        }
        Update: {
          adjust_minutes?: number
          created_at?: string
          cut_minutes?: number | null
          ended_by?: string | null
          from_quarter?: number
          from_row?: number
          in_progress_row?: number | null
          part_id?: string | null
          session_id?: string
          to_quarter?: number
          to_row?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "craft_sitting_details_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "craft_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_sitting_details_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: true
            referencedRelation: "work_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_timers: {
        Row: {
          adjust_seconds: number
          banked_seconds: number
          created_at: string
          last_done_seconds: number | null
          part_id: string | null
          paused_at: string | null
          project_id: string
          running_since: string | null
          sitting_started_at: string
          start_quarter: number
          start_row: number
          updated_at: string
          user_id: string
          version: number
        }
        ComputedFields: never
        Insert: {
          adjust_seconds?: number
          banked_seconds?: number
          created_at?: string
          last_done_seconds?: number | null
          part_id?: string | null
          paused_at?: string | null
          project_id: string
          running_since?: string | null
          sitting_started_at: string
          start_quarter?: number
          start_row: number
          updated_at?: string
          user_id: string
          version?: number
        }
        Update: {
          adjust_seconds?: number
          banked_seconds?: number
          created_at?: string
          last_done_seconds?: number | null
          part_id?: string | null
          paused_at?: string | null
          project_id?: string
          running_since?: string | null
          sitting_started_at?: string
          start_quarter?: number
          start_row?: number
          updated_at?: string
          user_id?: string
          version?: number
        }
        Relationships: [
          {
            foreignKeyName: "craft_timers_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "craft_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_timers_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      craft_yarns: {
        Row: {
          color: string | null
          created_at: string
          id: string
          name: string
          part_id: string | null
          project_id: string
          role: string | null
          runouts: NonNullable<Json>
          skeins_on_hand: number | null
          updated_at: string
          user_id: string
          weight: string | null
          yards_needed: number | null
          yards_needed_min: number | null
          yards_per_skein: number | null
        }
        ComputedFields: never
        Insert: {
          color?: string | null
          created_at?: string
          id?: string
          name: string
          part_id?: string | null
          project_id: string
          role?: string | null
          runouts?: NonNullable<Json>
          skeins_on_hand?: number | null
          updated_at?: string
          user_id: string
          weight?: string | null
          yards_needed?: number | null
          yards_needed_min?: number | null
          yards_per_skein?: number | null
        }
        Update: {
          color?: string | null
          created_at?: string
          id?: string
          name?: string
          part_id?: string | null
          project_id?: string
          role?: string | null
          runouts?: NonNullable<Json>
          skeins_on_hand?: number | null
          updated_at?: string
          user_id?: string
          weight?: string | null
          yards_needed?: number | null
          yards_needed_min?: number | null
          yards_per_skein?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "craft_yarns_part_id_fkey"
            columns: ["part_id"]
            isOneToOne: false
            referencedRelation: "craft_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "craft_yarns_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      focus_directives: {
        Row: {
          created_at: string
          created_by: string
          ends_at: string | null
          id: string
          is_active: boolean
          reason: string | null
          scope_id: string | null
          scope_type: string
          scope_value: string | null
          starts_at: string | null
          strength: string
          text: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by: string
          ends_at?: string | null
          id?: string
          is_active?: boolean
          reason?: string | null
          scope_id?: string | null
          scope_type: string
          scope_value?: string | null
          starts_at?: string | null
          strength?: string
          text: string
        }
        Update: {
          created_at?: string
          created_by?: string
          ends_at?: string | null
          id?: string
          is_active?: boolean
          reason?: string | null
          scope_id?: string | null
          scope_type?: string
          scope_value?: string | null
          starts_at?: string | null
          strength?: string
          text?: string
        }
        Relationships: [
          {
            foreignKeyName: "focus_directives_scope_id_fkey"
            columns: ["scope_id"]
            isOneToOne: false
            referencedRelation: "implementations"
            referencedColumns: ["id"]
          },
        ]
      }
      implementations: {
        Row: {
          color: string | null
          created_at: string
          health_snapshot: Json | null
          id: string
          keywords: string[]
          name: string
          next_milestone: string
          next_milestone_date: string | null
          phase: Database["public"]["Enums"]["impl_phase"]
          portfolio_rank: number
          priority_note: string | null
          priority_weight: number
          rag: Database["public"]["Enums"]["rag_status"]
          stakeholders: string[]
          status_summary: string
          target_date: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          color?: string | null
          created_at?: string
          health_snapshot?: Json | null
          id?: string
          keywords?: string[]
          name: string
          next_milestone?: string
          next_milestone_date?: string | null
          phase?: Database["public"]["Enums"]["impl_phase"]
          portfolio_rank?: number
          priority_note?: string | null
          priority_weight?: number
          rag?: Database["public"]["Enums"]["rag_status"]
          stakeholders?: string[]
          status_summary?: string
          target_date?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          color?: string | null
          created_at?: string
          health_snapshot?: Json | null
          id?: string
          keywords?: string[]
          name?: string
          next_milestone?: string
          next_milestone_date?: string | null
          phase?: Database["public"]["Enums"]["impl_phase"]
          portfolio_rank?: number
          priority_note?: string | null
          priority_weight?: number
          rag?: Database["public"]["Enums"]["rag_status"]
          stakeholders?: string[]
          status_summary?: string
          target_date?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      inbox_items: {
        Row: {
          created_at: string
          dedupe_key: string | null
          extraction_confidence: number | null
          extraction_model: string | null
          extraction_version: number
          from_email: string | null
          from_name: string | null
          id: string
          llm_extraction_json: Json | null
          processing_error: string | null
          received_at: string
          source: string
          source_message_id: string | null
          source_url: string | null
          subject: string
          triage_state: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          dedupe_key?: string | null
          extraction_confidence?: number | null
          extraction_model?: string | null
          extraction_version?: number
          from_email?: string | null
          from_name?: string | null
          id?: string
          llm_extraction_json?: Json | null
          processing_error?: string | null
          received_at: string
          source: string
          source_message_id?: string | null
          source_url?: string | null
          subject: string
          triage_state?: string
          user_id: string
        }
        Update: {
          created_at?: string
          dedupe_key?: string | null
          extraction_confidence?: number | null
          extraction_model?: string | null
          extraction_version?: number
          from_email?: string | null
          from_name?: string | null
          id?: string
          llm_extraction_json?: Json | null
          processing_error?: string | null
          received_at?: string
          source?: string
          source_message_id?: string | null
          source_url?: string | null
          subject?: string
          triage_state?: string
          user_id?: string
        }
        Relationships: []
      }
      ingestion_events: {
        Row: {
          created_at: string
          detail: string | null
          id: string
          inbox_item_id: string | null
          ok: boolean
          stage: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          detail?: string | null
          id?: string
          inbox_item_id?: string | null
          ok?: boolean
          stage: string
          user_id: string
        }
        Update: {
          created_at?: string
          detail?: string | null
          id?: string
          inbox_item_id?: string | null
          ok?: boolean
          stage?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "ingestion_events_inbox_item_id_fkey"
            columns: ["inbox_item_id"]
            isOneToOne: false
            referencedRelation: "inbox_items"
            referencedColumns: ["id"]
          },
        ]
      }
      intelligence_artifact_contract_links: {
        Row: {
          artifact_id: string
          contract_snapshot_id: string
          contract_type: string
          created_at: string
          id: string
          link_role: string
          promotion_family_key: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          artifact_id: string
          contract_snapshot_id: string
          contract_type: string
          created_at?: string
          id?: string
          link_role: string
          promotion_family_key: string
          user_id: string
        }
        Update: {
          artifact_id?: string
          contract_snapshot_id?: string
          contract_type?: string
          created_at?: string
          id?: string
          link_role?: string
          promotion_family_key?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "intelligence_artifact_contract_links_artifact_id_fkey"
            columns: ["artifact_id"]
            isOneToOne: false
            referencedRelation: "intelligence_artifacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intelligence_artifact_contract_links_contract_snapshot_id_fkey"
            columns: ["contract_snapshot_id"]
            isOneToOne: false
            referencedRelation: "intelligence_contract_snapshots"
            referencedColumns: ["id"]
          },
        ]
      }
      intelligence_artifact_family_coverage: {
        Row: {
          artifact_id: string
          canonical_subject_key: string
          contract_type: string
          created_at: string
          id: string
          is_primary: boolean
          promotion_family_key: string
          subject_key: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          artifact_id: string
          canonical_subject_key: string
          contract_type: string
          created_at?: string
          id?: string
          is_primary?: boolean
          promotion_family_key: string
          subject_key: string
          user_id: string
        }
        Update: {
          artifact_id?: string
          canonical_subject_key?: string
          contract_type?: string
          created_at?: string
          id?: string
          is_primary?: boolean
          promotion_family_key?: string
          subject_key?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "intelligence_artifact_family_coverage_artifact_id_fkey"
            columns: ["artifact_id"]
            isOneToOne: false
            referencedRelation: "intelligence_artifacts"
            referencedColumns: ["id"]
          },
        ]
      }
      intelligence_artifact_reminder_executions: {
        Row: {
          artifact_id: string
          completed_at: string | null
          created_at: string
          execution_kind: string
          id: string
          payload: NonNullable<Json>
          started_at: string
          status: string
          task_comment_id: string | null
          task_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          artifact_id: string
          completed_at?: string | null
          created_at?: string
          execution_kind: string
          id?: string
          payload?: NonNullable<Json>
          started_at: string
          status: string
          task_comment_id?: string | null
          task_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          artifact_id?: string
          completed_at?: string | null
          created_at?: string
          execution_kind?: string
          id?: string
          payload?: NonNullable<Json>
          started_at?: string
          status?: string
          task_comment_id?: string | null
          task_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "intelligence_artifact_reminder_executions_artifact_id_fkey"
            columns: ["artifact_id"]
            isOneToOne: false
            referencedRelation: "intelligence_artifacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intelligence_artifact_reminder_executions_task_comment_id_fkey"
            columns: ["task_comment_id"]
            isOneToOne: false
            referencedRelation: "task_comments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intelligence_artifact_reminder_executions_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      intelligence_artifact_status_transitions: {
        Row: {
          artifact_id: string
          created_at: string
          from_status: string | null
          id: string
          note: string | null
          payload: NonNullable<Json>
          to_status: string
          triggered_by: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          artifact_id: string
          created_at?: string
          from_status?: string | null
          id?: string
          note?: string | null
          payload?: NonNullable<Json>
          to_status: string
          triggered_by?: string
          user_id: string
        }
        Update: {
          artifact_id?: string
          created_at?: string
          from_status?: string | null
          id?: string
          note?: string | null
          payload?: NonNullable<Json>
          to_status?: string
          triggered_by?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "intelligence_artifact_status_transitions_artifact_id_fkey"
            columns: ["artifact_id"]
            isOneToOne: false
            referencedRelation: "intelligence_artifacts"
            referencedColumns: ["id"]
          },
        ]
      }
      intelligence_artifacts: {
        Row: {
          artifact_evidence: NonNullable<Json>
          artifact_kind: string
          available_actions: NonNullable<Json>
          confidence: string
          content_hash: string
          created_at: string
          grouping_key: string | null
          id: string
          last_evaluated_at: string
          primary_contract_type: string
          reason: string
          review_payload: NonNullable<Json>
          severity: string
          status: string
          subject_key: string
          summary: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          artifact_evidence?: NonNullable<Json>
          artifact_kind: string
          available_actions?: NonNullable<Json>
          confidence: string
          content_hash: string
          created_at?: string
          grouping_key?: string | null
          id?: string
          last_evaluated_at: string
          primary_contract_type: string
          reason: string
          review_payload?: NonNullable<Json>
          severity: string
          status: string
          subject_key: string
          summary: string
          updated_at?: string
          user_id: string
        }
        Update: {
          artifact_evidence?: NonNullable<Json>
          artifact_kind?: string
          available_actions?: NonNullable<Json>
          confidence?: string
          content_hash?: string
          created_at?: string
          grouping_key?: string | null
          id?: string
          last_evaluated_at?: string
          primary_contract_type?: string
          reason?: string
          review_payload?: NonNullable<Json>
          severity?: string
          status?: string
          subject_key?: string
          summary?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      intelligence_contract_snapshots: {
        Row: {
          canonical_subject_key: string
          confidence: string
          content_hash: string
          contract_type: string
          created_at: string
          detected_at: string
          evidence_payload: NonNullable<Json>
          id: string
          metrics_payload: NonNullable<Json>
          promotion_family_key: string
          provenance_payload: NonNullable<Json>
          reason: string
          severity: string
          subject_payload: NonNullable<Json>
          summary: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          canonical_subject_key: string
          confidence: string
          content_hash: string
          contract_type: string
          created_at?: string
          detected_at: string
          evidence_payload?: NonNullable<Json>
          id?: string
          metrics_payload?: NonNullable<Json>
          promotion_family_key: string
          provenance_payload?: NonNullable<Json>
          reason: string
          severity: string
          subject_payload?: NonNullable<Json>
          summary: string
          user_id: string
        }
        Update: {
          canonical_subject_key?: string
          confidence?: string
          content_hash?: string
          contract_type?: string
          created_at?: string
          detected_at?: string
          evidence_payload?: NonNullable<Json>
          id?: string
          metrics_payload?: NonNullable<Json>
          promotion_family_key?: string
          provenance_payload?: NonNullable<Json>
          reason?: string
          severity?: string
          subject_payload?: NonNullable<Json>
          summary?: string
          user_id?: string
        }
        Relationships: []
      }
      intelligence_promotion_events: {
        Row: {
          artifact_id: string | null
          contract_snapshot_id: string | null
          created_at: string
          details: NonNullable<Json>
          event_type: string
          id: string
          promotion_family_key: string
          suppression_reason: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          artifact_id?: string | null
          contract_snapshot_id?: string | null
          created_at?: string
          details?: NonNullable<Json>
          event_type: string
          id?: string
          promotion_family_key: string
          suppression_reason?: string | null
          user_id: string
        }
        Update: {
          artifact_id?: string | null
          contract_snapshot_id?: string | null
          created_at?: string
          details?: NonNullable<Json>
          event_type?: string
          id?: string
          promotion_family_key?: string
          suppression_reason?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "intelligence_promotion_events_artifact_id_fkey"
            columns: ["artifact_id"]
            isOneToOne: false
            referencedRelation: "intelligence_artifacts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "intelligence_promotion_events_contract_snapshot_id_fkey"
            columns: ["contract_snapshot_id"]
            isOneToOne: false
            referencedRelation: "intelligence_contract_snapshots"
            referencedColumns: ["id"]
          },
        ]
      }
      launch_app_store_manual_reads: {
        Row: {
          created_at: string
          data_through: string
          first_downloads: number
          id: string
          impressions: number
          product_page_views: number
          read_on: string
          updated_at: string
          user_id: string
          window_label: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          data_through: string
          first_downloads: number
          id?: string
          impressions: number
          product_page_views: number
          read_on: string
          updated_at?: string
          user_id: string
          window_label: string
        }
        Update: {
          created_at?: string
          data_through?: string
          first_downloads?: number
          id?: string
          impressions?: number
          product_page_views?: number
          read_on?: string
          updated_at?: string
          user_id?: string
          window_label?: string
        }
        Relationships: []
      }
      launch_apple_instances: {
        Row: {
          created_at: string
          fetched_at: string
          granularity: string
          instance_id: string
          processing_date: string
          report_name: string
          rows_parsed: number
          segment_count: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          fetched_at?: string
          granularity: string
          instance_id: string
          processing_date: string
          report_name: string
          rows_parsed?: number
          segment_count?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          fetched_at?: string
          granularity?: string
          instance_id?: string
          processing_date?: string
          report_name?: string
          rows_parsed?: number
          segment_count?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      launch_metric_daily: {
        Row: {
          apple_processing_date: string | null
          created_at: string
          dimension: string
          metric: string
          metric_date: string
          source: string
          updated_at: string
          user_id: string
          value: number
          variant: string | null
        }
        ComputedFields: never
        Insert: {
          apple_processing_date?: string | null
          created_at?: string
          dimension?: string
          metric: string
          metric_date: string
          source: string
          updated_at?: string
          user_id: string
          value: number
          variant?: string | null
        }
        Update: {
          apple_processing_date?: string | null
          created_at?: string
          dimension?: string
          metric?: string
          metric_date?: string
          source?: string
          updated_at?: string
          user_id?: string
          value?: number
          variant?: string | null
        }
        Relationships: []
      }
      launch_metric_runs: {
        Row: {
          created_at: string
          finished_at: string | null
          id: string
          kind: string
          sources: NonNullable<Json>
          started_at: string
          status: string
          trigger: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          finished_at?: string | null
          id?: string
          kind: string
          sources?: NonNullable<Json>
          started_at?: string
          status?: string
          trigger: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          finished_at?: string | null
          id?: string
          kind?: string
          sources?: NonNullable<Json>
          started_at?: string
          status?: string
          trigger?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      launch_milestones: {
        Row: {
          created_at: string
          happened_at: string
          id: string
          kind: string
          label: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          happened_at: string
          id?: string
          kind: string
          label: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          happened_at?: string
          id?: string
          kind?: string
          label?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      launch_reddit_posts: {
        Row: {
          comments: number | null
          created_at: string
          id: string
          label: string
          posted_at: string
          stats_as_of: string | null
          subreddit: string
          updated_at: string
          upvotes: number | null
          user_id: string
          views: number | null
        }
        ComputedFields: never
        Insert: {
          comments?: number | null
          created_at?: string
          id?: string
          label: string
          posted_at: string
          stats_as_of?: string | null
          subreddit: string
          updated_at?: string
          upvotes?: number | null
          user_id: string
          views?: number | null
        }
        Update: {
          comments?: number | null
          created_at?: string
          id?: string
          label?: string
          posted_at?: string
          stats_as_of?: string | null
          subreddit?: string
          updated_at?: string
          upvotes?: number | null
          user_id?: string
          views?: number | null
        }
        Relationships: []
      }
      launch_source_snapshots: {
        Row: {
          as_of_date: string
          captured_at: string
          created_at: string
          id: string
          payload: NonNullable<Json>
          source: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          as_of_date: string
          captured_at?: string
          created_at?: string
          id?: string
          payload: NonNullable<Json>
          source: string
          updated_at?: string
          user_id: string
        }
        Update: {
          as_of_date?: string
          captured_at?: string
          created_at?: string
          id?: string
          payload?: NonNullable<Json>
          source?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      llm_model_catalog: {
        Row: {
          created_at: string
          display_name: string
          enabled: boolean
          id: string
          input_price_per_1m_usd: number | null
          model_id: string
          output_price_per_1m_usd: number | null
          pricing_is_placeholder: boolean
          pricing_tier: string | null
          provider: string
          sort_order: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          display_name: string
          enabled?: boolean
          id?: string
          input_price_per_1m_usd?: number | null
          model_id: string
          output_price_per_1m_usd?: number | null
          pricing_is_placeholder?: boolean
          pricing_tier?: string | null
          provider: string
          sort_order?: number
          updated_at?: string
        }
        Update: {
          created_at?: string
          display_name?: string
          enabled?: boolean
          id?: string
          input_price_per_1m_usd?: number | null
          model_id?: string
          output_price_per_1m_usd?: number | null
          pricing_is_placeholder?: boolean
          pricing_tier?: string | null
          provider?: string
          sort_order?: number
          updated_at?: string
        }
        Relationships: []
      }
      llm_usage_events: {
        Row: {
          cache_status: string | null
          created_at: string
          error_code: string | null
          error_message: string | null
          estimated_cost_usd: number | null
          feature: string
          id: string
          input_tokens: number | null
          latency_ms: number
          model_catalog_id: string | null
          model_id: string | null
          model_source: string | null
          output_tokens: number | null
          pricing_is_placeholder: boolean | null
          pricing_tier: string | null
          provider: string | null
          request_fingerprint: string | null
          status: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          cache_status?: string | null
          created_at?: string
          error_code?: string | null
          error_message?: string | null
          estimated_cost_usd?: number | null
          feature?: string
          id?: string
          input_tokens?: number | null
          latency_ms?: number
          model_catalog_id?: string | null
          model_id?: string | null
          model_source?: string | null
          output_tokens?: number | null
          pricing_is_placeholder?: boolean | null
          pricing_tier?: string | null
          provider?: string | null
          request_fingerprint?: string | null
          status: string
          user_id: string
        }
        Update: {
          cache_status?: string | null
          created_at?: string
          error_code?: string | null
          error_message?: string | null
          estimated_cost_usd?: number | null
          feature?: string
          id?: string
          input_tokens?: number | null
          latency_ms?: number
          model_catalog_id?: string | null
          model_id?: string | null
          model_source?: string | null
          output_tokens?: number | null
          pricing_is_placeholder?: boolean | null
          pricing_tier?: string | null
          provider?: string | null
          request_fingerprint?: string | null
          status?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "llm_usage_events_model_catalog_id_fkey"
            columns: ["model_catalog_id"]
            isOneToOne: false
            referencedRelation: "llm_model_catalog"
            referencedColumns: ["id"]
          },
        ]
      }
      llm_user_preferences: {
        Row: {
          active_model_id: string | null
          created_at: string
          feature: string
          id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          active_model_id?: string | null
          created_at?: string
          feature?: string
          id?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          active_model_id?: string | null
          created_at?: string
          feature?: string
          id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "llm_user_preferences_active_model_id_fkey"
            columns: ["active_model_id"]
            isOneToOne: false
            referencedRelation: "llm_model_catalog"
            referencedColumns: ["id"]
          },
        ]
      }
      note_decisions: {
        Row: {
          created_at: string
          decided_at: string | null
          decided_by_stakeholder_id: string | null
          decision_status: string
          id: string
          note_id: string
          summary: string
          title: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          decided_at?: string | null
          decided_by_stakeholder_id?: string | null
          decision_status?: string
          id?: string
          note_id: string
          summary: string
          title: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          decided_at?: string | null
          decided_by_stakeholder_id?: string | null
          decision_status?: string
          id?: string
          note_id?: string
          summary?: string
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "note_decisions_decided_by_stakeholder_id_fkey"
            columns: ["decided_by_stakeholder_id"]
            isOneToOne: false
            referencedRelation: "stakeholders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "note_decisions_note_id_fkey"
            columns: ["note_id"]
            isOneToOne: false
            referencedRelation: "notes"
            referencedColumns: ["id"]
          },
        ]
      }
      note_links: {
        Row: {
          created_at: string
          entity_id: string
          entity_type: string
          id: string
          link_role: string
          note_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          entity_id: string
          entity_type: string
          id?: string
          link_role?: string
          note_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          entity_id?: string
          entity_type?: string
          id?: string
          link_role?: string
          note_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "note_links_note_id_fkey"
            columns: ["note_id"]
            isOneToOne: false
            referencedRelation: "notes"
            referencedColumns: ["id"]
          },
        ]
      }
      note_tasks: {
        Row: {
          created_at: string
          id: string
          note_id: string
          relationship_type: string
          task_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          note_id: string
          relationship_type?: string
          task_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          note_id?: string
          relationship_type?: string
          task_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "note_tasks_note_id_fkey"
            columns: ["note_id"]
            isOneToOne: false
            referencedRelation: "notes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "note_tasks_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      notes: {
        Row: {
          body_markdown: string
          created_at: string
          id: string
          last_reviewed_at: string | null
          note_type: string
          pinned: boolean
          status: string
          title: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          body_markdown?: string
          created_at?: string
          id?: string
          last_reviewed_at?: string | null
          note_type: string
          pinned?: boolean
          status?: string
          title: string
          updated_at?: string
          user_id: string
        }
        Update: {
          body_markdown?: string
          created_at?: string
          id?: string
          last_reviewed_at?: string | null
          note_type?: string
          pinned?: boolean
          status?: string
          title?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      oauth_mcp_access_tokens: {
        Row: {
          client_id: string
          created_at: string
          expires_at: string
          id: string
          revoked_at: string | null
          scope: string
          token_hash: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          client_id: string
          created_at?: string
          expires_at: string
          id?: string
          revoked_at?: string | null
          scope: string
          token_hash: string
          user_id: string
        }
        Update: {
          client_id?: string
          created_at?: string
          expires_at?: string
          id?: string
          revoked_at?: string | null
          scope?: string
          token_hash?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "oauth_mcp_access_tokens_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "oauth_mcp_clients"
            referencedColumns: ["client_id"]
          },
        ]
      }
      oauth_mcp_authorization_codes: {
        Row: {
          client_id: string
          code_challenge: string
          code_challenge_method: string
          code_hash: string
          created_at: string
          expires_at: string
          id: string
          redirect_uri: string
          scope: string
          used_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          client_id: string
          code_challenge: string
          code_challenge_method?: string
          code_hash: string
          created_at?: string
          expires_at: string
          id?: string
          redirect_uri: string
          scope: string
          used_at?: string | null
          user_id: string
        }
        Update: {
          client_id?: string
          code_challenge?: string
          code_challenge_method?: string
          code_hash?: string
          created_at?: string
          expires_at?: string
          id?: string
          redirect_uri?: string
          scope?: string
          used_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "oauth_mcp_authorization_codes_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "oauth_mcp_clients"
            referencedColumns: ["client_id"]
          },
        ]
      }
      oauth_mcp_clients: {
        Row: {
          client_id: string
          client_name: string | null
          created_at: string
          grant_types: string[]
          id: string
          metadata: NonNullable<Json>
          redirect_uris: string[]
          response_types: string[]
          scope: string
          token_endpoint_auth_method: string
        }
        ComputedFields: never
        Insert: {
          client_id: string
          client_name?: string | null
          created_at?: string
          grant_types?: string[]
          id?: string
          metadata?: NonNullable<Json>
          redirect_uris: string[]
          response_types?: string[]
          scope?: string
          token_endpoint_auth_method?: string
        }
        Update: {
          client_id?: string
          client_name?: string | null
          created_at?: string
          grant_types?: string[]
          id?: string
          metadata?: NonNullable<Json>
          redirect_uris?: string[]
          response_types?: string[]
          scope?: string
          token_endpoint_auth_method?: string
        }
        Relationships: []
      }
      oauth_mcp_refresh_tokens: {
        Row: {
          client_id: string
          created_at: string
          expires_at: string
          id: string
          replaced_by_token_hash: string | null
          revoked_at: string | null
          scope: string
          token_hash: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          client_id: string
          created_at?: string
          expires_at: string
          id?: string
          replaced_by_token_hash?: string | null
          revoked_at?: string | null
          scope: string
          token_hash: string
          user_id: string
        }
        Update: {
          client_id?: string
          created_at?: string
          expires_at?: string
          id?: string
          replaced_by_token_hash?: string | null
          revoked_at?: string | null
          scope?: string
          token_hash?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "oauth_mcp_refresh_tokens_client_id_fkey"
            columns: ["client_id"]
            isOneToOne: false
            referencedRelation: "oauth_mcp_clients"
            referencedColumns: ["client_id"]
          },
        ]
      }
      plans: {
        Row: {
          applied_at: string | null
          created_at: string
          created_by: string
          id: string
          inputs_snapshot: NonNullable<Json>
          plan_date: string
          plan_json: NonNullable<Json>
          reasons_json: NonNullable<Json>
          source: string
          status: string
        }
        ComputedFields: never
        Insert: {
          applied_at?: string | null
          created_at?: string
          created_by: string
          id?: string
          inputs_snapshot: NonNullable<Json>
          plan_date: string
          plan_json: NonNullable<Json>
          reasons_json: NonNullable<Json>
          source?: string
          status?: string
        }
        Update: {
          applied_at?: string | null
          created_at?: string
          created_by?: string
          id?: string
          inputs_snapshot?: NonNullable<Json>
          plan_date?: string
          plan_json?: NonNullable<Json>
          reasons_json?: NonNullable<Json>
          source?: string
          status?: string
        }
        Relationships: []
      }
      project_sections: {
        Row: {
          created_at: string
          id: string
          name: string
          planned_end: string | null
          planned_start: string | null
          project_id: string
          sort_order: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          planned_end?: string | null
          planned_start?: string | null
          project_id: string
          sort_order?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          planned_end?: string | null
          planned_start?: string | null
          project_id?: string
          sort_order?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_sections_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_status_updates: {
        Row: {
          blockers: string[]
          captured_for_date: string
          changes_today: string[]
          created_at: string
          id: string
          implementation_id: string | null
          model: string | null
          needs_decision: string | null
          next_step: string | null
          payload: Json | null
          project_id: string
          rag: Database["public"]["Enums"]["rag_status"] | null
          related_task_ids: string[]
          source: string
          summary: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          blockers?: string[]
          captured_for_date?: string
          changes_today?: string[]
          created_at?: string
          id?: string
          implementation_id?: string | null
          model?: string | null
          needs_decision?: string | null
          next_step?: string | null
          payload?: Json | null
          project_id: string
          rag?: Database["public"]["Enums"]["rag_status"] | null
          related_task_ids?: string[]
          source?: string
          summary: string
          updated_at?: string
          user_id: string
        }
        Update: {
          blockers?: string[]
          captured_for_date?: string
          changes_today?: string[]
          created_at?: string
          id?: string
          implementation_id?: string | null
          model?: string | null
          needs_decision?: string | null
          next_step?: string | null
          payload?: Json | null
          project_id?: string
          rag?: Database["public"]["Enums"]["rag_status"] | null
          related_task_ids?: string[]
          source?: string
          summary?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_status_updates_implementation_id_fkey"
            columns: ["implementation_id"]
            isOneToOne: false
            referencedRelation: "implementations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_status_updates_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
        ]
      }
      project_template_sections: {
        Row: {
          created_at: string
          id: string
          name: string
          sort_order: number
          template_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          sort_order?: number
          template_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          sort_order?: number
          template_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "project_template_sections_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "project_templates"
            referencedColumns: ["id"]
          },
        ]
      }
      project_template_tasks: {
        Row: {
          blocker: boolean
          checklist_items: string[]
          created_at: string
          description: string | null
          id: string
          needs_review: boolean
          priority_score: number
          relative_due_days: number | null
          sort_order: number
          status: Database["public"]["Enums"]["task_status"]
          task_type: Database["public"]["Enums"]["task_type"]
          template_id: string
          template_section_id: string | null
          title: string
          updated_at: string
          user_id: string
          waiting_on: string | null
        }
        ComputedFields: never
        Insert: {
          blocker?: boolean
          checklist_items?: string[]
          created_at?: string
          description?: string | null
          id?: string
          needs_review?: boolean
          priority_score?: number
          relative_due_days?: number | null
          sort_order?: number
          status?: Database["public"]["Enums"]["task_status"]
          task_type?: Database["public"]["Enums"]["task_type"]
          template_id: string
          template_section_id?: string | null
          title: string
          updated_at?: string
          user_id: string
          waiting_on?: string | null
        }
        Update: {
          blocker?: boolean
          checklist_items?: string[]
          created_at?: string
          description?: string | null
          id?: string
          needs_review?: boolean
          priority_score?: number
          relative_due_days?: number | null
          sort_order?: number
          status?: Database["public"]["Enums"]["task_status"]
          task_type?: Database["public"]["Enums"]["task_type"]
          template_id?: string
          template_section_id?: string | null
          title?: string
          updated_at?: string
          user_id?: string
          waiting_on?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "project_template_tasks_template_id_fkey"
            columns: ["template_id"]
            isOneToOne: false
            referencedRelation: "project_templates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "project_template_tasks_template_section_id_fkey"
            columns: ["template_section_id"]
            isOneToOne: false
            referencedRelation: "project_template_sections"
            referencedColumns: ["id"]
          },
        ]
      }
      project_templates: {
        Row: {
          created_at: string
          default_rag: Database["public"]["Enums"]["rag_status"]
          default_stage: Database["public"]["Enums"]["project_stage"]
          default_status_summary: string
          description: string | null
          id: string
          is_active: boolean
          name: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          default_rag?: Database["public"]["Enums"]["rag_status"]
          default_stage?: Database["public"]["Enums"]["project_stage"]
          default_status_summary?: string
          description?: string | null
          id?: string
          is_active?: boolean
          name: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          default_rag?: Database["public"]["Enums"]["rag_status"]
          default_stage?: Database["public"]["Enums"]["project_stage"]
          default_status_summary?: string
          description?: string | null
          id?: string
          is_active?: boolean
          name?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      projects: {
        Row: {
          color: string | null
          created_at: string
          description: string | null
          id: string
          implementation_id: string | null
          name: string
          pace_settings: Json | null
          portfolio_rank: number
          rag: Database["public"]["Enums"]["rag_status"]
          servicenow_spm_id: string | null
          stage: Database["public"]["Enums"]["project_stage"]
          status_summary: string
          tags: string[]
          target_date: string | null
          unit_label: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          color?: string | null
          created_at?: string
          description?: string | null
          id?: string
          implementation_id?: string | null
          name: string
          pace_settings?: Json | null
          portfolio_rank?: number
          rag?: Database["public"]["Enums"]["rag_status"]
          servicenow_spm_id?: string | null
          stage?: Database["public"]["Enums"]["project_stage"]
          status_summary?: string
          tags?: string[]
          target_date?: string | null
          unit_label?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          color?: string | null
          created_at?: string
          description?: string | null
          id?: string
          implementation_id?: string | null
          name?: string
          pace_settings?: Json | null
          portfolio_rank?: number
          rag?: Database["public"]["Enums"]["rag_status"]
          servicenow_spm_id?: string | null
          stage?: Database["public"]["Enums"]["project_stage"]
          status_summary?: string
          tags?: string[]
          target_date?: string | null
          unit_label?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "projects_implementation_id_fkey"
            columns: ["implementation_id"]
            isOneToOne: false
            referencedRelation: "implementations"
            referencedColumns: ["id"]
          },
        ]
      }
      recurring_instances: {
        Row: {
          created_at: string
          id: string
          scheduled_date: string
          task_id: string | null
          template_task_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          scheduled_date: string
          task_id?: string | null
          template_task_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          scheduled_date?: string
          task_id?: string | null
          template_task_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "recurring_instances_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "recurring_instances_template_task_id_fkey"
            columns: ["template_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      sprints: {
        Row: {
          created_at: string
          end_date: string
          focus_implementation_id: string | null
          id: string
          name: string
          start_date: string
          theme: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          end_date: string
          focus_implementation_id?: string | null
          id?: string
          name: string
          start_date: string
          theme?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          end_date?: string
          focus_implementation_id?: string | null
          id?: string
          name?: string
          start_date?: string
          theme?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "sprints_focus_implementation_id_fkey"
            columns: ["focus_implementation_id"]
            isOneToOne: false
            referencedRelation: "implementations"
            referencedColumns: ["id"]
          },
        ]
      }
      stakeholders: {
        Row: {
          context: NonNullable<Json>
          created_at: string
          email: string | null
          id: string
          is_high_priority: boolean
          name: string
          notes: string | null
          organization: string | null
          role: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          context?: NonNullable<Json>
          created_at?: string
          email?: string | null
          id?: string
          is_high_priority?: boolean
          name: string
          notes?: string | null
          organization?: string | null
          role?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          context?: NonNullable<Json>
          created_at?: string
          email?: string | null
          id?: string
          is_high_priority?: boolean
          name?: string
          notes?: string | null
          organization?: string | null
          role?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      status_updates: {
        Row: {
          created_at: string
          created_by: string
          id: string
          implementation_id: string
          related_task_ids: string[]
          update_text: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string
          id?: string
          implementation_id: string
          related_task_ids?: string[]
          update_text: string
          user_id: string
        }
        Update: {
          created_at?: string
          created_by?: string
          id?: string
          implementation_id?: string
          related_task_ids?: string[]
          update_text?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "status_updates_implementation_id_fkey"
            columns: ["implementation_id"]
            isOneToOne: false
            referencedRelation: "implementations"
            referencedColumns: ["id"]
          },
        ]
      }
      task_auto_blocks: {
        Row: {
          block_follow_up_at: string | null
          blocked_at: string
          cleared_waiting_on: boolean | null
          closed_at: string | null
          closed_reason: string | null
          created_at: string
          filled_waiting_on: string | null
          id: string
          prior_blocked_reason: string | null
          prior_follow_up_at: string | null
          prior_status: string
          prior_waiting_on: string | null
          restored_status: boolean | null
          task_id: string
          unblock_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          block_follow_up_at?: string | null
          blocked_at: string
          cleared_waiting_on?: boolean | null
          closed_at?: string | null
          closed_reason?: string | null
          created_at?: string
          filled_waiting_on?: string | null
          id?: string
          prior_blocked_reason?: string | null
          prior_follow_up_at?: string | null
          prior_status: string
          prior_waiting_on?: string | null
          restored_status?: boolean | null
          task_id: string
          unblock_id?: string | null
          user_id: string
        }
        Update: {
          block_follow_up_at?: string | null
          blocked_at?: string
          cleared_waiting_on?: boolean | null
          closed_at?: string | null
          closed_reason?: string | null
          created_at?: string
          filled_waiting_on?: string | null
          id?: string
          prior_blocked_reason?: string | null
          prior_follow_up_at?: string | null
          prior_status?: string
          prior_waiting_on?: string | null
          restored_status?: boolean | null
          task_id?: string
          unblock_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_auto_blocks_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_breaks: {
        Row: {
          created_at: string
          fingerprint: string
          id: string
          project_created: boolean
          project_id: string | null
          section_created: boolean
          section_id: string | null
          task_ids: string[]
          umbrella_comment_id: string | null
          umbrella_task_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          fingerprint: string
          id?: string
          project_created?: boolean
          project_id?: string | null
          section_created?: boolean
          section_id?: string | null
          task_ids: string[]
          umbrella_comment_id?: string | null
          umbrella_task_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          fingerprint?: string
          id?: string
          project_created?: boolean
          project_id?: string | null
          section_created?: boolean
          section_id?: string | null
          task_ids?: string[]
          umbrella_comment_id?: string | null
          umbrella_task_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_breaks_umbrella_task_id_fkey"
            columns: ["umbrella_task_id"]
            isOneToOne: true
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_checklist_items: {
        Row: {
          completed_at: string | null
          craft_part_id: string | null
          craft_row: number | null
          created_at: string
          id: string
          is_done: boolean
          sort_order: number
          task_id: string
          text: string
          unit_count: number | null
          user_id: string
          work_type: string | null
        }
        ComputedFields: never
        Insert: {
          completed_at?: string | null
          craft_part_id?: string | null
          craft_row?: number | null
          created_at?: string
          id?: string
          is_done?: boolean
          sort_order?: number
          task_id: string
          text: string
          unit_count?: number | null
          user_id: string
          work_type?: string | null
        }
        Update: {
          completed_at?: string | null
          craft_part_id?: string | null
          craft_row?: number | null
          created_at?: string
          id?: string
          is_done?: boolean
          sort_order?: number
          task_id?: string
          text?: string
          unit_count?: number | null
          user_id?: string
          work_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "task_checklist_items_craft_part_id_fkey"
            columns: ["craft_part_id"]
            isOneToOne: false
            referencedRelation: "craft_parts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_checklist_items_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_comments: {
        Row: {
          content: string
          created_at: string
          id: string
          source: string
          task_id: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          content: string
          created_at?: string
          id?: string
          source?: string
          task_id: string
          updated_at?: string
          user_id: string
        }
        Update: {
          content?: string
          created_at?: string
          id?: string
          source?: string
          task_id?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_comments_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_date_cascade_moves: {
        Row: {
          cascade_id: string
          comment_id: string | null
          created_at: string
          id: string
          new_due_at: string
          new_priority_score: number | null
          old_due_at: string
          old_priority_score: number | null
          restore_comment_id: string | null
          restored_at: string | null
          task_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          cascade_id: string
          comment_id?: string | null
          created_at?: string
          id?: string
          new_due_at: string
          new_priority_score?: number | null
          old_due_at: string
          old_priority_score?: number | null
          restore_comment_id?: string | null
          restored_at?: string | null
          task_id: string
          user_id: string
        }
        Update: {
          cascade_id?: string
          comment_id?: string | null
          created_at?: string
          id?: string
          new_due_at?: string
          new_priority_score?: number | null
          old_due_at?: string
          old_priority_score?: number | null
          restore_comment_id?: string | null
          restored_at?: string | null
          task_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_date_cascade_moves_cascade_id_fkey"
            columns: ["cascade_id"]
            isOneToOne: false
            referencedRelation: "task_date_cascades"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_date_cascade_moves_comment_id_fkey"
            columns: ["comment_id"]
            isOneToOne: false
            referencedRelation: "task_comments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_date_cascade_moves_restore_comment_id_fkey"
            columns: ["restore_comment_id"]
            isOneToOne: false
            referencedRelation: "task_comments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_date_cascade_moves_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_date_cascades: {
        Row: {
          created_at: string
          delta_workdays: number
          id: string
          mode: string
          moved_count: number
          project_flags: NonNullable<Json>
          replaces_cascade_id: string | null
          root_change_id: string | null
          root_new_due_at: string
          root_old_due_at: string | null
          root_task_id: string
          scope: string
          source: string
          undone_at: string | null
          undone_reason: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          delta_workdays: number
          id?: string
          mode: string
          moved_count?: number
          project_flags?: NonNullable<Json>
          replaces_cascade_id?: string | null
          root_change_id?: string | null
          root_new_due_at: string
          root_old_due_at?: string | null
          root_task_id: string
          scope: string
          source: string
          undone_at?: string | null
          undone_reason?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          delta_workdays?: number
          id?: string
          mode?: string
          moved_count?: number
          project_flags?: NonNullable<Json>
          replaces_cascade_id?: string | null
          root_change_id?: string | null
          root_new_due_at?: string
          root_old_due_at?: string | null
          root_task_id?: string
          scope?: string
          source?: string
          undone_at?: string | null
          undone_reason?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_date_cascades_replaces_cascade_id_fkey"
            columns: ["replaces_cascade_id"]
            isOneToOne: false
            referencedRelation: "task_date_cascades"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_date_cascades_root_task_id_fkey"
            columns: ["root_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_dependencies: {
        Row: {
          created_at: string
          depends_on_commitment_id: string | null
          depends_on_task_id: string | null
          id: string
          is_resolved: boolean
          resolved_at: string | null
          task_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          depends_on_commitment_id?: string | null
          depends_on_task_id?: string | null
          id?: string
          is_resolved?: boolean
          resolved_at?: string | null
          task_id: string
          user_id: string
        }
        Update: {
          created_at?: string
          depends_on_commitment_id?: string | null
          depends_on_task_id?: string | null
          id?: string
          is_resolved?: boolean
          resolved_at?: string | null
          task_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_dependencies_blocked_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_dependencies_blocker_task_id_fkey"
            columns: ["depends_on_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_dependencies_depends_on_commitment_id_fkey"
            columns: ["depends_on_commitment_id"]
            isOneToOne: false
            referencedRelation: "commitments"
            referencedColumns: ["id"]
          },
        ]
      }
      task_due_moves: {
        Row: {
          id: string
          moved_at: string
          new_due_at: string | null
          old_due_at: string | null
          source: string
          task_id: string
          user_id: string
          xact_id: number
        }
        ComputedFields: never
        Insert: {
          id?: string
          moved_at?: string
          new_due_at?: string | null
          old_due_at?: string | null
          source?: string
          task_id: string
          user_id: string
          xact_id?: number
        }
        Update: {
          id?: string
          moved_at?: string
          new_due_at?: string | null
          old_due_at?: string | null
          source?: string
          task_id?: string
          user_id?: string
          xact_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "task_due_moves_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_due_moves_install: {
        Row: {
          id: boolean
          installed_at: string
        }
        ComputedFields: never
        Insert: {
          id?: boolean
          installed_at: string
        }
        Update: {
          id?: boolean
          installed_at?: string
        }
        Relationships: []
      }
      task_plan_moves: {
        Row: {
          id: string
          moved_at: string
          new_plan_day: string | null
          old_plan_day: string | null
          reason: string
          source: string
          task_id: string
          user_id: string
          xact_id: number
        }
        ComputedFields: never
        Insert: {
          id?: string
          moved_at?: string
          new_plan_day?: string | null
          old_plan_day?: string | null
          reason?: string
          source?: string
          task_id: string
          user_id: string
          xact_id?: number
        }
        Update: {
          id?: string
          moved_at?: string
          new_plan_day?: string | null
          old_plan_day?: string | null
          reason?: string
          source?: string
          task_id?: string
          user_id?: string
          xact_id?: number
        }
        Relationships: [
          {
            foreignKeyName: "task_plan_moves_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_status_transitions: {
        Row: {
          created_at: string
          from_status: string | null
          id: string
          task_id: string
          to_status: string
          transitioned_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          from_status?: string | null
          id?: string
          task_id: string
          to_status: string
          transitioned_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          from_status?: string | null
          id?: string
          task_id?: string
          to_status?: string
          transitioned_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "task_status_transitions_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      task_unblock_retries: {
        Row: {
          attempts: number
          blocker_id: string
          blocker_type: string
          closed_at: string | null
          closed_reason: string | null
          error_code: string | null
          failed_at: string
          id: string
          kind: string
          last_attempt_at: string | null
          task_due_at: string | null
          task_due_change_id: string | null
          task_id: string
          task_status: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          attempts?: number
          blocker_id: string
          blocker_type: string
          closed_at?: string | null
          closed_reason?: string | null
          error_code?: string | null
          failed_at?: string
          id?: string
          kind: string
          last_attempt_at?: string | null
          task_due_at?: string | null
          task_due_change_id?: string | null
          task_id: string
          task_status: string
          user_id: string
        }
        Update: {
          attempts?: number
          blocker_id?: string
          blocker_type?: string
          closed_at?: string | null
          closed_reason?: string | null
          error_code?: string | null
          failed_at?: string
          id?: string
          kind?: string
          last_attempt_at?: string | null
          task_due_at?: string | null
          task_due_change_id?: string | null
          task_id?: string
          task_status?: string
          user_id?: string
        }
        Relationships: []
      }
      task_unblocks: {
        Row: {
          blocker_commitment_id: string | null
          blocker_task_id: string | null
          blocker_type: string
          cleared_at: string | null
          cleared_reason: string | null
          comment_id: string | null
          created_at: string
          due_changed: boolean
          id: string
          is_recurring: boolean
          landing_date: string
          new_due_at: string | null
          new_due_change_id: string | null
          new_priority_score: number | null
          new_status: string
          prior_due_at: string | null
          prior_priority_score: number | null
          prior_status: string
          revert_comment_id: string | null
          revert_due_restored: boolean | null
          revert_status_restored: boolean | null
          reverted_at: string | null
          reverted_by_id: string | null
          reverted_by_type: string | null
          status_changed: boolean
          task_id: string
          unblocked_at: string
          user_id: string
          waited_on_commitment_ids: string[]
          waited_on_task_ids: string[]
        }
        ComputedFields: never
        Insert: {
          blocker_commitment_id?: string | null
          blocker_task_id?: string | null
          blocker_type: string
          cleared_at?: string | null
          cleared_reason?: string | null
          comment_id?: string | null
          created_at?: string
          due_changed?: boolean
          id?: string
          is_recurring?: boolean
          landing_date: string
          new_due_at?: string | null
          new_due_change_id?: string | null
          new_priority_score?: number | null
          new_status: string
          prior_due_at?: string | null
          prior_priority_score?: number | null
          prior_status: string
          revert_comment_id?: string | null
          revert_due_restored?: boolean | null
          revert_status_restored?: boolean | null
          reverted_at?: string | null
          reverted_by_id?: string | null
          reverted_by_type?: string | null
          status_changed?: boolean
          task_id: string
          unblocked_at: string
          user_id: string
          waited_on_commitment_ids?: string[]
          waited_on_task_ids?: string[]
        }
        Update: {
          blocker_commitment_id?: string | null
          blocker_task_id?: string | null
          blocker_type?: string
          cleared_at?: string | null
          cleared_reason?: string | null
          comment_id?: string | null
          created_at?: string
          due_changed?: boolean
          id?: string
          is_recurring?: boolean
          landing_date?: string
          new_due_at?: string | null
          new_due_change_id?: string | null
          new_priority_score?: number | null
          new_status?: string
          prior_due_at?: string | null
          prior_priority_score?: number | null
          prior_status?: string
          revert_comment_id?: string | null
          revert_due_restored?: boolean | null
          revert_status_restored?: boolean | null
          reverted_at?: string | null
          reverted_by_id?: string | null
          reverted_by_type?: string | null
          status_changed?: boolean
          task_id?: string
          unblocked_at?: string
          user_id?: string
          waited_on_commitment_ids?: string[]
          waited_on_task_ids?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "task_unblocks_blocker_commitment_id_fkey"
            columns: ["blocker_commitment_id"]
            isOneToOne: false
            referencedRelation: "commitments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_unblocks_blocker_task_id_fkey"
            columns: ["blocker_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_unblocks_comment_id_fkey"
            columns: ["comment_id"]
            isOneToOne: false
            referencedRelation: "task_comments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_unblocks_revert_comment_id_fkey"
            columns: ["revert_comment_id"]
            isOneToOne: false
            referencedRelation: "task_comments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "task_unblocks_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
      tasks: {
        Row: {
          actual_minutes: number | null
          base_priority: number
          blocked_reason: Database["public"]["Enums"]["blocked_reason"] | null
          blocker: boolean
          created_at: string
          description: string | null
          due_at: string | null
          due_change_id: string | null
          estimate_source: Database["public"]["Enums"]["estimate_source"]
          estimated_minutes: number
          external_source_id: string | null
          external_source_system: string | null
          follow_up_at: string | null
          id: string
          implementation_id: string | null
          inbox_item_id: string | null
          is_recurring_template: boolean
          is_sample: boolean
          last_generated_at: string | null
          latest_instance_id: string | null
          needs_review: boolean
          owner: string
          owner_label: string | null
          parent_task_id: string | null
          pinned: boolean
          pinned_excerpt: string | null
          plan_day: string | null
          priority_score: number
          project_id: string | null
          recurrence: Json | null
          recurring_template_id: string | null
          section_id: string | null
          source_checklist_item_id: string | null
          source_type: string
          source_url: string | null
          sprint_id: string | null
          stakeholder_mentions: string[]
          start_at: string | null
          status: Database["public"]["Enums"]["task_status"]
          status_line: string | null
          tags: string[]
          task_type: Database["public"]["Enums"]["task_type"]
          title: string
          unblocked_at: string | null
          unit_count: number | null
          updated_at: string
          user_id: string
          waiting_on: string | null
          work_type: string | null
          famcal_eligible: boolean | null
        }
        ComputedFields: "famcal_eligible"
        Insert: {
          actual_minutes?: number | null
          base_priority?: number
          blocked_reason?: Database["public"]["Enums"]["blocked_reason"] | null
          blocker?: boolean
          created_at?: string
          description?: string | null
          due_at?: string | null
          due_change_id?: string | null
          estimate_source?: Database["public"]["Enums"]["estimate_source"]
          estimated_minutes?: number
          external_source_id?: string | null
          external_source_system?: string | null
          follow_up_at?: string | null
          id?: string
          implementation_id?: string | null
          inbox_item_id?: string | null
          is_recurring_template?: boolean
          is_sample?: boolean
          last_generated_at?: string | null
          latest_instance_id?: string | null
          needs_review?: boolean
          owner?: string
          owner_label?: string | null
          parent_task_id?: string | null
          pinned?: boolean
          pinned_excerpt?: string | null
          plan_day?: string | null
          priority_score?: number
          project_id?: string | null
          recurrence?: Json | null
          recurring_template_id?: string | null
          section_id?: string | null
          source_checklist_item_id?: string | null
          source_type?: string
          source_url?: string | null
          sprint_id?: string | null
          stakeholder_mentions?: string[]
          start_at?: string | null
          status?: Database["public"]["Enums"]["task_status"]
          status_line?: string | null
          tags?: string[]
          task_type?: Database["public"]["Enums"]["task_type"]
          title: string
          unblocked_at?: string | null
          unit_count?: number | null
          updated_at?: string
          user_id: string
          waiting_on?: string | null
          work_type?: string | null
        }
        Update: {
          actual_minutes?: number | null
          base_priority?: number
          blocked_reason?: Database["public"]["Enums"]["blocked_reason"] | null
          blocker?: boolean
          created_at?: string
          description?: string | null
          due_at?: string | null
          due_change_id?: string | null
          estimate_source?: Database["public"]["Enums"]["estimate_source"]
          estimated_minutes?: number
          external_source_id?: string | null
          external_source_system?: string | null
          follow_up_at?: string | null
          id?: string
          implementation_id?: string | null
          inbox_item_id?: string | null
          is_recurring_template?: boolean
          is_sample?: boolean
          last_generated_at?: string | null
          latest_instance_id?: string | null
          needs_review?: boolean
          owner?: string
          owner_label?: string | null
          parent_task_id?: string | null
          pinned?: boolean
          pinned_excerpt?: string | null
          plan_day?: string | null
          priority_score?: number
          project_id?: string | null
          recurrence?: Json | null
          recurring_template_id?: string | null
          section_id?: string | null
          source_checklist_item_id?: string | null
          source_type?: string
          source_url?: string | null
          sprint_id?: string | null
          stakeholder_mentions?: string[]
          start_at?: string | null
          status?: Database["public"]["Enums"]["task_status"]
          status_line?: string | null
          tags?: string[]
          task_type?: Database["public"]["Enums"]["task_type"]
          title?: string
          unblocked_at?: string | null
          unit_count?: number | null
          updated_at?: string
          user_id?: string
          waiting_on?: string | null
          work_type?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "tasks_implementation_id_fkey"
            columns: ["implementation_id"]
            isOneToOne: false
            referencedRelation: "implementations"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_inbox_item_id_fkey"
            columns: ["inbox_item_id"]
            isOneToOne: false
            referencedRelation: "inbox_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_latest_instance_id_fkey"
            columns: ["latest_instance_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_parent_task_id_fkey"
            columns: ["parent_task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_recurring_template_id_fkey"
            columns: ["recurring_template_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_section_id_fkey"
            columns: ["section_id"]
            isOneToOne: false
            referencedRelation: "project_sections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "tasks_sprint_id_fkey"
            columns: ["sprint_id"]
            isOneToOne: false
            referencedRelation: "sprints"
            referencedColumns: ["id"]
          },
        ]
      }
      today_sync_events: {
        Row: {
          created_at: string
          demoted: number
          id: string
          promoted: number
          skipped_pinned: number
          synced_at: string
          task_ids: string[]
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          demoted?: number
          id?: string
          promoted?: number
          skipped_pinned?: number
          synced_at?: string
          task_ids?: string[]
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          demoted?: number
          id?: string
          promoted?: number
          skipped_pinned?: number
          synced_at?: string
          task_ids?: string[]
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      work_session_items: {
        Row: {
          checklist_item_id: string
          created_at: string
          in_progress: boolean
          session_id: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          checklist_item_id: string
          created_at?: string
          in_progress?: boolean
          session_id: string
          user_id: string
        }
        Update: {
          checklist_item_id?: string
          created_at?: string
          in_progress?: boolean
          session_id?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "work_session_items_checklist_item_id_fkey"
            columns: ["checklist_item_id"]
            isOneToOne: false
            referencedRelation: "task_checklist_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_session_items_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "work_sessions"
            referencedColumns: ["id"]
          },
        ]
      }
      work_sessions: {
        Row: {
          created_at: string
          ended_at: string | null
          exclude_from_stats: boolean
          exclude_reason: string | null
          extra_units: number | null
          extra_work_type: string | null
          id: string
          minutes: number
          note: string | null
          project_id: string
          session_date: string
          source: string
          source_ref: string | null
          started_at: string | null
          task_id: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          ended_at?: string | null
          exclude_from_stats?: boolean
          exclude_reason?: string | null
          extra_units?: number | null
          extra_work_type?: string | null
          id?: string
          minutes: number
          note?: string | null
          project_id: string
          session_date: string
          source?: string
          source_ref?: string | null
          started_at?: string | null
          task_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          ended_at?: string | null
          exclude_from_stats?: boolean
          exclude_reason?: string | null
          extra_units?: number | null
          extra_work_type?: string | null
          id?: string
          minutes?: number
          note?: string | null
          project_id?: string
          session_date?: string
          source?: string
          source_ref?: string | null
          started_at?: string | null
          task_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "work_sessions_project_id_fkey"
            columns: ["project_id"]
            isOneToOne: false
            referencedRelation: "projects"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "work_sessions_task_id_fkey"
            columns: ["task_id"]
            isOneToOne: false
            referencedRelation: "tasks"
            referencedColumns: ["id"]
          },
        ]
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      add_business_days: {
        Args: { num_days: number; start_date: string }
        Returns: string
      }
      apply_task_date_cascade: {
        Args: {
          p_delta_workdays: number
          p_mode: string
          p_moves: Json
          p_root_change_id?: string
          p_root_new_due_at: string
          p_root_old_due_at: string
          p_root_task_id: string
          p_root_title: string
          p_root_was_visible: boolean
          p_scope: string
          p_source: string
          p_user_id: string
        }
        Returns: Json
      }
      break_task_into_tasks: {
        Args: { p_request: Json; p_task_id: string; p_user_id: string }
        Returns: Json
      }
      brief_item_transition: {
        Args: {
          p_expected_state: string
          p_fields?: Json
          p_item_id: string
          p_state: string
          p_task?: Json
          p_task_updates?: Json
          p_user_id: string
        }
        Returns: Json
      }
      brief_refresh_content: {
        Args: {
          p_brief_id: string
          p_content: Json
          p_covered_meeting_ids: string[]
          p_refresh: Json
          p_user_id: string
        }
        Returns: Json
      }
      checklist_insert_items: {
        Args: {
          p_after_item_id?: string
          p_at_start?: boolean
          p_items: Json
          p_task_id: string
          p_user_id: string
        }
        Returns: {
          completed_at: string | null
          craft_part_id: string | null
          craft_row: number | null
          created_at: string
          id: string
          is_done: boolean
          sort_order: number
          task_id: string
          text: string
          unit_count: number | null
          user_id: string
          work_type: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "task_checklist_items"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      clear_task_unblock: {
        Args: { p_reason?: string; p_task_id: string; p_user_id: string }
        Returns: Json
      }
      craft_add_back: {
        Args: { p_session_id: string; p_user_id: string }
        Returns: Json
      }
      craft_add_back_undo: {
        Args: { p_change_id: string; p_user_id: string }
        Returns: Json
      }
      craft_add_sitting_rows: {
        Args: {
          p_expected_row: number
          p_from_row: number
          p_part_id: string
          p_project_id: string
          p_session_id: string
          p_to_row: number
          p_user_id: string
        }
        Returns: Json
      }
      craft_apply_units: {
        Args: { p_project_id: string; p_units: Json; p_user_id: string }
        Returns: number
      }
      craft_band_check: {
        Args: { p_segment_id: string; p_user_id: string }
        Returns: Json
      }
      craft_break_minutes: {
        Args: {
          p_part_id: string
          p_project_id: string
          p_row: number
          p_user_id: string
        }
        Returns: number
      }
      craft_check: {
        Args: { p_item_ids: string[]; p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_convert: {
        Args: { p_choices: Json; p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_convert_lines: {
        Args: { p_choices: Json; p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_convert_plan: {
        Args: { p_first?: Json; p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_convert_preview: {
        Args: { p_first?: Json; p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_count: {
        Args: {
          p_client_key: string
          p_mode: string
          p_part_id: string
          p_position: Json
          p_target: number
          p_user_id: string
        }
        Returns: Json
      }
      craft_counter_label: {
        Args: { p_text: string }
        Returns: {
          head: string
          num: number
          ranged: boolean
          rest: string
        }[]
      }
      craft_counter_rows: {
        Args: { p_part_id: string; p_user_id: string }
        Returns: {
          count_n: number
          craft_row: number
          is_done: boolean
          item_id: string
          n: number
          numbering: string
          of_n: number
          pos: number
          section_key: string
          section_name: string
          segment_id: string
          sort_order: number
          start_number: number
          task_id: string
          text: string
        }[]
      }
      craft_current_row: {
        Args: { p_part_id: string; p_total: number; p_user_id: string }
        Returns: number
      }
      craft_frog: {
        Args: {
          p_exclude_session_ids: string[]
          p_expected_row: number
          p_from_row: number
          p_idempotency_key: string
          p_note: string
          p_part_id: string
          p_to_row: number
          p_user_id: string
        }
        Returns: Json
      }
      craft_frog_074: {
        Args: {
          p_exclude_session_ids: string[]
          p_expected_row: number
          p_from_row: number
          p_idempotency_key: string
          p_note: string
          p_part_id: string
          p_to_row: number
          p_user_id: string
        }
        Returns: Json
      }
      craft_insert_row: {
        Args: {
          p_craft_row: number
          p_done: boolean
          p_part_id: string
          p_segment_id: string
          p_text: string
          p_units: number
          p_user_id: string
          p_work_type: string
        }
        Returns: string
      }
      craft_log_change: {
        Args: {
          p_client_key?: string
          p_details: Json
          p_fingerprint?: string
          p_is_change: boolean
          p_kind: string
          p_part_id: string
          p_position?: Json
          p_project_id: string
          p_section_key: string
          p_section_name: string
          p_segment_id: string
          p_task_id: string
          p_ticked?: string[]
          p_user_id: string
        }
        Returns: string
      }
      craft_log_sitting: {
        Args: {
          p_date: string
          p_ended_at: string
          p_expected_row: number
          p_from_row: number
          p_idempotency_key: string
          p_minutes: number
          p_note: string
          p_part_id: string
          p_started_at: string
          p_timer_version: number
          p_to_quarter: number
          p_to_row: number
          p_use_timer: boolean
          p_user_id: string
        }
        Returns: Json
      }
      craft_make_room: {
        Args: {
          p_need: number
          p_part_id: string
          p_segment_id: string
          p_user_id: string
        }
        Returns: number
      }
      craft_mark_reached: {
        Args: {
          p_confirm?: boolean
          p_part_id: string
          p_segment_id: string
          p_user_id: string
        }
        Returns: Json
      }
      craft_match: {
        Args: {
          p_match_segment_id: string
          p_segment_id: string
          p_user_id: string
        }
        Returns: Json
      }
      craft_measure_step: {
        Args: { p_segment_id: string; p_user_id: string }
        Returns: string
      }
      craft_new_row_text: {
        Args: {
          p_craft_row: number
          p_est?: boolean
          p_part_id: string
          p_pos: number
          p_section_key: string
          p_user_id: string
          p_words: string
        }
        Returns: string
      }
      craft_part_keeps: { Args: { p_part_id: string }; Returns: boolean }
      craft_part_lock: {
        Args: { p_part_id: string; p_user_id: string }
        Returns: {
          created_at: string
          id: string
          name: string
          project_id: string
          quarter: number
          quarter_row: number | null
          quarters: boolean
          ridges: boolean
          row_numbering: string | null
          row_word: string
          sort_order: number
          stitch_count: number | null
          total_rows: number
          updated_at: string
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "craft_parts"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      craft_partway_rounds: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: {
          item_id: string
          session_id: string
        }[]
      }
      craft_pick_part: {
        Args: {
          p_expected_part_id: string
          p_part_id: string
          p_user_id: string
        }
        Returns: Json
      }
      craft_plan_core: {
        Args: { p_project_id: string; p_reset: boolean; p_user_id: string }
        Returns: Json
      }
      craft_position: {
        Args: { p_part_id: string; p_user_id: string }
        Returns: Json
      }
      craft_raise_undo: {
        Args: { p_change_id: string; p_fingerprint: string; p_user_id: string }
        Returns: Json
      }
      craft_raise_undo_plan: {
        Args: { p_change_id: string; p_user_id: string }
        Returns: Json
      }
      craft_raise_undo_preview: {
        Args: { p_change_id: string; p_user_id: string }
        Returns: Json
      }
      craft_ravelry_target: {
        Args: { p_part_id: string; p_project_id: string; p_user_id: string }
        Returns: number
      }
      craft_reach: {
        Args: { p_fingerprint: string; p_part_id: string; p_user_id: string }
        Returns: Json
      }
      craft_reach_measure: { Args: { p_text: string }; Returns: boolean }
      craft_reach_piece_fp: {
        Args: { p_part_id: string; p_user_id: string }
        Returns: string
      }
      craft_reach_plan: {
        Args: { p_part_id: string; p_user_id: string }
        Returns: Json
      }
      craft_reach_preview: {
        Args: { p_part_id: string; p_user_id: string }
        Returns: Json
      }
      craft_reach_undo: {
        Args: { p_change_id: string; p_user_id: string }
        Returns: Json
      }
      craft_reach_words: { Args: { p_text: string }; Returns: string }
      craft_relabel: {
        Args: { p_choices: Json; p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_relabel_lock: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: undefined
      }
      craft_relabel_plan: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_relabel_preview: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_relabel_undo: {
        Args: { p_change_id: string; p_user_id: string }
        Returns: Json
      }
      craft_relabel_verify: {
        Args: { p_choices: Json; p_plan: Json }
        Returns: boolean
      }
      craft_remove_blockers: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: string[]
      }
      craft_remove_project: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_reset_blockers: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: string[]
      }
      craft_reset_decisions: {
        Args: { p_plan: Json; p_project_id: string; p_user_id: string }
        Returns: {
          at_row: number
          from_row: number
          kind: string
          new_part: number
          old_part_id: string
          ref: string
          to_row: number
        }[]
      }
      craft_reset_preview: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_reset_project: {
        Args: {
          p_fingerprint: string
          p_plan: Json
          p_project_id: string
          p_user_id: string
        }
        Returns: Json
      }
      craft_reset_state_text: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: string
      }
      craft_row_words: { Args: { p_text: string }; Returns: string }
      craft_rows: {
        Args: {
          p_client_key?: string
          p_expected_row: number
          p_mode: string
          p_part_id: string
          p_position?: Json
          p_segment_id?: string
          p_to_row: number
          p_user_id: string
        }
        Returns: Json
      }
      craft_rows_074: {
        Args: {
          p_expected_row: number
          p_mode: string
          p_part_id: string
          p_segment_id?: string
          p_to_row: number
          p_user_id: string
        }
        Returns: Json
      }
      craft_save_sitting: {
        Args: {
          p_date: string
          p_ended_at: string
          p_expected_row: number
          p_from_row: number
          p_idempotency_key: string
          p_in_progress: boolean
          p_minutes: number
          p_note: string
          p_part_id: string
          p_started_at: string
          p_timer_version: number
          p_to_quarter: number
          p_to_row: number
          p_use_timer: boolean
          p_user_id: string
        }
        Returns: Json
      }
      craft_screen_part: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: string
      }
      craft_section_facts: {
        Args: { p_done?: number; p_segment_id: string; p_user_id: string }
        Returns: Json
      }
      craft_section_side: {
        Args: {
          p_row_in_section: number
          p_segment_id: string
          p_user_id: string
        }
        Returns: string
      }
      craft_section_structure: {
        Args: {
          p_action: string
          p_changes?: Json
          p_fingerprint?: string
          p_segment_id: string
          p_user_id: string
        }
        Returns: Json
      }
      craft_sections: {
        Args: { p_part_id: string; p_user_id: string }
        Returns: Json
      }
      craft_segment_at: {
        Args: { p_part_id: string; p_row: number; p_user_id: string }
        Returns: {
          close_check: boolean
          created_at: string
          estimate_repeats: number | null
          flat: boolean
          from_row: number
          id: string
          kind: string
          match_segment_id: string | null
          measure_amount: number | null
          measure_text: string | null
          measure_unit: string | null
          name: string
          part_id: string
          reached_at: string | null
          reached_count: number | null
          repeat_rows: number
          row_word: string | null
          sort_order: number
          start_side: string | null
          start_stitches: number | null
          task_id: string | null
          to_row: number
          updated_at: string
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "craft_segments"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      craft_set_break: {
        Args: { p_minutes: number; p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_set_gear_from_ravelry: {
        Args: { p_gear: string; p_project_id: string; p_user_id: string }
        Returns: undefined
      }
      craft_set_row_gauge: {
        Args: {
          p_project_id: string
          p_rows_per_inch: number
          p_user_id: string
        }
        Returns: Json
      }
      craft_set_total: {
        Args: {
          p_expected_total: number
          p_how?: string
          p_part_id: string
          p_text?: string
          p_total: number
          p_user_id: string
          p_work_type?: string
        }
        Returns: Json
      }
      craft_setup_check_payload: {
        Args: {
          p_fingerprint: string
          p_need_craft: boolean
          p_plan: Json
          p_project_id: string
        }
        Returns: undefined
      }
      craft_setup_fingerprint: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: string
      }
      craft_setup_lock: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: boolean
      }
      craft_setup_plan: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_setup_project: {
        Args: {
          p_fingerprint: string
          p_plan: Json
          p_project_id: string
          p_user_id: string
        }
        Returns: Json
      }
      craft_setup_write: {
        Args: {
          p_plan: Json
          p_project_id: string
          p_user_id: string
          v_plan: Json
        }
        Returns: Json
      }
      craft_shaping_rounds: {
        Args: { p_segment_id: string; p_user_id: string }
        Returns: {
          change: number
          n: number
          round: number
          step: number
          words: string
        }[]
      }
      craft_sitting_rows: {
        Args: { p_part_id: string; p_session_id: string; p_user_id: string }
        Returns: Json
      }
      craft_switch_back: {
        Args: { p_fingerprint: string; p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_switch_back_plan: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_switch_back_preview: {
        Args: { p_project_id: string; p_user_id: string }
        Returns: Json
      }
      craft_switch_back_undo: {
        Args: { p_change_id: string; p_user_id: string }
        Returns: Json
      }
      craft_tick_is_correction: {
        Args: { p_item_id: string; p_user_id: string }
        Returns: boolean
      }
      craft_timer: {
        Args: {
          p_action: string
          p_expected_version?: number
          p_force?: boolean
          p_minutes?: number
          p_part_id?: string
          p_project_id: string
          p_user_id: string
        }
        Returns: Json
      }
      craft_timer_cut: {
        Args: { p_cur: number; p_part_id: string; p_user_id: string }
        Returns: Json
      }
      craft_timer_elapsed: {
        Args: {
          p_adjust: number
          p_banked: number
          p_now: string
          p_running_since: string
        }
        Returns: number
      }
      craft_timer_quiet: {
        Args: {
          p_action: string
          p_client_key?: string
          p_expected_version?: number
          p_part_id?: string
          p_project_id: string
          p_user_id: string
        }
        Returns: Json
      }
      craft_timer_state: {
        Args: { p_now: string; p_user_id: string }
        Returns: Json
      }
      craft_unmatch: {
        Args: { p_segment_id: string; p_user_id: string }
        Returns: Json
      }
      craft_unreach: {
        Args: { p_change_id: string; p_user_id: string }
        Returns: Json
      }
      delete_task_checked: {
        Args: { p_force?: boolean; p_task_id: string; p_user_id: string }
        Returns: Json
      }
      famcal_add_personal_task_comment: {
        Args: {
          p_content: string
          p_source?: string
          p_task_id: string
          p_user_id: string
        }
        Returns: {
          content: string
          created_at: string
          id: string
          source: string
          task_id: string
          updated_at: string
          user_id: string
        }[]
        SetofOptions: {
          from: "*"
          to: "task_comments"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      famcal_eligible: {
        Args: {
          t: Omit<
            Database["public"]["Tables"]["tasks"]["Row"],
            Database["public"]["Tables"]["tasks"]["ComputedFields"]
          >
        }
        Returns: boolean
      }
      get_blocked_by_tasks: {
        Args: { p_task_id: string }
        Returns: {
          blocker: boolean
          dependency_id: string
          implementation_id: string
          implementation_name: string
          status: Database["public"]["Enums"]["task_status"]
          task_id: string
          title: string
        }[]
      }
      get_blocking_tasks: {
        Args: { p_task_id: string }
        Returns: {
          blocker: boolean
          dependency_id: string
          implementation_id: string
          implementation_name: string
          status: Database["public"]["Enums"]["task_status"]
          task_id: string
          title: string
        }[]
      }
      get_implementation_with_stats: {
        Args: { impl_id: string }
        Returns: {
          blockers_count: number
          created_at: string
          id: string
          keywords: string[]
          name: string
          next_action_id: string
          next_action_title: string
          next_milestone: string
          next_milestone_date: string
          phase: Database["public"]["Enums"]["impl_phase"]
          rag: Database["public"]["Enums"]["rag_status"]
          stakeholders: string[]
          status_summary: string
          target_date: string
          updated_at: string
          user_id: string
        }[]
      }
      get_today_tasks: {
        Args: { p_user_id: string }
        Returns: {
          due_at: string
          estimated_minutes: number
          implementation_name: string
          priority_score: number
          status: Database["public"]["Enums"]["task_status"]
          task_id: string
          title: string
        }[]
      }
      instantiate_project_template: {
        Args: {
          p_implementation_id?: string
          p_kickoff_date: string
          p_project_name?: string
          p_template_id: string
          p_user_id: string
        }
        Returns: {
          created_checklist_items: number
          created_sections: number
          created_tasks: number
          project_id: string
        }[]
      }
      note_link_target_uuid: { Args: { p_entity_id: string }; Returns: string }
      prune_llm_usage_events: { Args: { p_max_age?: string }; Returns: number }
      replace_task_date_cascade: {
        Args: {
          p_delta_workdays: number
          p_mode: string
          p_moves: Json
          p_replace_cascade_id: string
          p_restore: Json
          p_root_change_id?: string
          p_root_new_due_at: string
          p_root_old_due_at: string
          p_root_task_id: string
          p_root_title: string
          p_root_was_visible: boolean
          p_source: string
          p_user_id: string
        }
        Returns: Json
      }
      restore_pulled_plan: {
        Args: {
          p_due_at: string
          p_from: string
          p_move_id: string
          p_task_id: string
          p_to: string
          p_user_id: string
        }
        Returns: Json
      }
      set_task_parent: {
        Args: {
          p_check_only?: boolean
          p_parent_task_id: string
          p_status?: string
          p_task_id: string
          p_user_id: string
        }
        Returns: Json
      }
      sync_today_tasks: {
        Args: { p_task_ids: string[]; p_today?: string; p_user_id: string }
        Returns: {
          demoted: number
          promoted: number
          skipped_in_progress: number
          skipped_ineligible: number
          skipped_personal: number
          skipped_pinned: number
          sync_at: string
        }[]
      }
      task_auto_block_apply: {
        Args: {
          p_block: boolean
          p_now: string
          p_task_id: string
          p_user_id: string
        }
        Returns: string
      }
      task_auto_block_refresh_note: {
        Args: { p_task_id: string; p_user_id: string }
        Returns: boolean
      }
      task_auto_block_settle: {
        Args: { p_now: string; p_task_id: string; p_user_id: string }
        Returns: string
      }
      task_auto_block_text: {
        Args: { p_task_id: string; p_user_id: string }
        Returns: string
      }
      task_break_fingerprint: {
        Args: {
          p_comment_id: string
          p_project_id: string
          p_section_id: string
          p_task_ids: string[]
          p_user_id: string
        }
        Returns: string
      }
      task_break_lock_for_undo: {
        Args: {
          p_comment_id: string
          p_project_id: string
          p_section_id: string
          p_task_ids: string[]
          p_user_id: string
        }
        Returns: boolean
      }
      task_date_cascade_apply_core: {
        Args: {
          p_adopt: boolean
          p_delta_workdays: number
          p_mode: string
          p_moves: Json
          p_replaces_cascade_id: string
          p_root_change_id: string
          p_root_new_due_at: string
          p_root_old_due_at: string
          p_root_task_id: string
          p_root_title: string
          p_root_was_visible: boolean
          p_scope: string
          p_source: string
          p_user_id: string
        }
        Returns: Json
      }
      task_date_cascade_current: {
        Args: {
          p_root_change_id?: string
          p_root_new_due_at: string
          p_root_task_id: string
          p_user_id: string
        }
        Returns: string
      }
      task_date_cascade_lock: {
        Args: {
          p_extra_project_ids?: string[]
          p_scope: string
          p_task_ids: string[]
          p_user_id: string
        }
        Returns: string[]
      }
      task_date_cascade_score_unchanged: {
        Args: {
          p_base_priority: number
          p_mentions: string[]
          p_planned: Json
          p_status: string
          p_title: string
        }
        Returns: boolean
      }
      task_date_cascade_undo_core: {
        Args: {
          p_cascade_id: string
          p_reason: string
          p_restore: Json
          p_root_kept: boolean
          p_user_id: string
        }
        Returns: Json
      }
      task_graph_lock_key: { Args: { p_user_id: string }; Returns: number }
      task_unblock_day_label: { Args: { p_day: string }; Returns: string }
      task_unblock_due_boost: {
        Args: { p_due_at: string; p_now: string }
        Returns: number
      }
      task_unblock_end_of_day: { Args: { p_day: string }; Returns: string }
      task_unblock_landing_date: {
        Args: { p_is_personal: boolean; p_now: string }
        Returns: string
      }
      task_unblock_priority: {
        Args: {
          p_base: number
          p_due_at: string
          p_mentions: string[]
          p_now: string
          p_score: number
          p_status: string
          p_title: string
          p_user_id: string
        }
        Returns: number
      }
      task_unblock_process_waiter: {
        Args: {
          p_entered_done: boolean
          p_now: string
          p_target_id: string
          p_type: string
          p_user_id: string
          p_waiting_id: string
        }
        Returns: string
      }
      task_unblock_run_retries: {
        Args: { p_limit?: number; p_user_id: string }
        Returns: Json
      }
      undo_break_task_into_tasks: {
        Args: { p_request: Json; p_task_id: string; p_user_id: string }
        Returns: Json
      }
      undo_task_date_cascade: {
        Args: {
          p_cascade_id: string
          p_restore: Json
          p_restore_root: boolean
          p_root_change_id?: string
          p_root_expected_due_at: string
          p_root_priority: Json
          p_root_restore_due_at: string
          p_root_task_id: string
          p_user_id: string
        }
        Returns: Json
      }
      upsert_project_template: {
        Args: {
          p_default_rag?: Database["public"]["Enums"]["rag_status"]
          p_default_stage?: Database["public"]["Enums"]["project_stage"]
          p_default_status_summary?: string
          p_description?: string
          p_is_active?: boolean
          p_name?: string
          p_sections?: Json
          p_tasks?: Json
          p_template_id?: string
          p_user_id: string
        }
        Returns: {
          checklist_item_count: number
          section_count: number
          task_count: number
          template_id: string
        }[]
      }
      work_session_create: {
        Args: {
          p_item_ids?: string[]
          p_mark_done?: boolean
          p_session: Json
          p_user_id: string
        }
        Returns: Json
      }
      work_session_delete: {
        Args: { p_session_id: string; p_user_id: string }
        Returns: Json
      }
      work_session_update: {
        Args: {
          p_changes: Json
          p_item_ids?: string[]
          p_session_id: string
          p_user_id: string
        }
        Returns: Json
      }
      work_sessions_assert_caller: {
        Args: { p_user_id: string }
        Returns: undefined
      }
      work_sessions_item_tasks: {
        Args: { p_item_ids: string[]; p_user_id: string }
        Returns: string[]
      }
      work_sessions_lock_tasks: {
        Args: { p_task_ids: string[]; p_user_id: string }
        Returns: undefined
      }
      work_sessions_out_of_scope_items: {
        Args: { p_item_ids: string[]; p_project_id: string; p_user_id: string }
        Returns: string[]
      }
    }
    Enums: {
      blocked_reason:
        | "prerequisite"
        | "need_info"
        | "decision"
        | "approval"
        | "external"
        | "other"
      commitment_direction: "ours" | "theirs"
      commitment_status: "Open" | "Done" | "Dropped"
      estimate_source: "default" | "llm" | "manual"
      impl_phase:
        | "Intake"
        | "Discovery"
        | "Design"
        | "Build"
        | "Test"
        | "Training"
        | "GoLive"
        | "Hypercare"
        | "Steady State"
        | "Sundown"
      project_stage:
        | "Proposed"
        | "Planned"
        | "Ready"
        | "In Progress"
        | "Blocked"
        | "Review"
        | "Done"
        | "On Hold"
        | "Cancelled"
      rag_status: "Green" | "Yellow" | "Red"
      task_status:
        | "Backlog"
        | "Planned"
        | "In Progress"
        | "Blocked/Waiting"
        | "Parked"
        | "Missed"
        | "Done"
      task_type:
        | "Ticket"
        | "MeetingPrep"
        | "FollowUp"
        | "Admin"
        | "Build"
        | "Task"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      blocked_reason: [
        "prerequisite",
        "need_info",
        "decision",
        "approval",
        "external",
        "other",
      ],
      commitment_direction: ["ours", "theirs"],
      commitment_status: ["Open", "Done", "Dropped"],
      estimate_source: ["default", "llm", "manual"],
      impl_phase: [
        "Intake",
        "Discovery",
        "Design",
        "Build",
        "Test",
        "Training",
        "GoLive",
        "Hypercare",
        "Steady State",
        "Sundown",
      ],
      project_stage: [
        "Proposed",
        "Planned",
        "Ready",
        "In Progress",
        "Blocked",
        "Review",
        "Done",
        "On Hold",
        "Cancelled",
      ],
      rag_status: ["Green", "Yellow", "Red"],
      task_status: [
        "Backlog",
        "Planned",
        "In Progress",
        "Blocked/Waiting",
        "Parked",
        "Missed",
        "Done",
      ],
      task_type: [
        "Ticket",
        "MeetingPrep",
        "FollowUp",
        "Admin",
        "Build",
        "Task",
      ],
    },
  },
} as const

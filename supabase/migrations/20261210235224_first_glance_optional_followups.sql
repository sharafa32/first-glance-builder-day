alter table public.first_glance_responses
  add column would_use text
    constraint first_glance_responses_would_use_check
    check (would_use in ('yes', 'maybe', 'no')),
  add column use_case text
    constraint first_glance_responses_use_case_check
    check (char_length(btrim(use_case)) between 1 and 600);

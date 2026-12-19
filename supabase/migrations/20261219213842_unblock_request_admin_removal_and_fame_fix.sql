-- Unblock acceptance is +10 fame total; active hunt requests can be removed by the site owner only.

create or replace function public.jacos_review_upload(p_id uuid, p_accept boolean, p_note text default null)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_actor  text;
  v_upload public.jacos_uploads;
  v_fame   integer;
  v_unblocks integer;
  v_owner  uuid;
  v_req    public.jacos_unblock_requests;
  v_link   text;
begin
  select username into v_actor from public.jacos_profiles where user_id = auth.uid();
  if v_actor is null or not public.jacos_is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select * into v_upload from public.jacos_uploads where id = p_id;
  if v_upload.id is null then raise exception 'no such upload'; end if;
  select count(*) into v_unblocks from public.jacos_unblocks where upload_id = p_id;

  update public.jacos_uploads
     set status = case when p_accept then 'approved' else 'denied' end,
         review_note = p_note, reviewed_by = v_actor, reviewed_at = now()
   where id = p_id;

  /* the copy that lands is the page the request points at */
  select x.sc_link into v_link from public.jacos_unblocks x where x.upload_id = p_id limit 1;

  v_req := null;
  if v_upload.unblock_request_id is not null then
    select * into v_req from public.jacos_unblock_requests where id = v_upload.unblock_request_id;
  elsif v_link is not null then
    select * into v_req from public.jacos_unblock_requests r
     where r.status = 'claimed' and r.fulfilled_upload = p_id
     limit 1;
  end if;

  if p_accept then
    v_fame := case when v_unblocks > 0 then 10 else 1 end;
    update public.jacos_profiles set fame = fame + v_fame, updated_at = now()
     where user_id = v_upload.user_id;

    perform public.jacos_notify(
      v_upload.user_id, 'upload_accepted',
      'Your song was accepted',
      v_upload.title || ' is live at /' || v_upload.username || '/' || v_upload.slug
        || ' - +' || v_fame || ' fame'
        || case when v_unblocks > 0 then ' (unblock bonus)' else '' end,
      v_upload.artwork_url,
      '/' || v_upload.username || '/' || v_upload.slug,
      v_actor);

    insert into public.jacos_notifications (user_id, kind, title, body, icon_url, link, actor)
    select h.from_id, 'new_song',
           v_upload.username || ' uploaded a new song',
           v_upload.title, v_upload.artwork_url,
           '/' || v_upload.username || '/' || v_upload.slug, v_upload.username
      from public.jacos_hypes h where h.to_id = v_upload.user_id;

    /* the request is answered: it leaves the hunt, and everyone who asked
       about it hears that it is playable */
    if v_req.id is not null and v_req.status <> 'fulfilled' then
      update public.jacos_unblock_requests
         set status = 'fulfilled', fulfilled_by = v_upload.username, fulfilled_upload = p_id
       where id = v_req.id;

      insert into public.jacos_notifications (user_id, kind, title, body, icon_url, link, actor)
      select w.user_id, 'unblock_fulfilled',
             'Unblocked: ' || v_req.title,
             'Playable now at /' || v_upload.username || '/' || v_upload.slug
               || ' — @' || v_upload.username || ' gets the hype.',
             v_upload.artwork_url,
             '/' || v_upload.username || '/' || v_upload.slug, v_upload.username
        from public.jacos_unblock_watches w
       where w.request_id = v_req.id;

      /* the asker is always told, even if they never said they were watching */
      if not exists (
        select 1 from public.jacos_unblock_watches w
         where w.request_id = v_req.id and w.user_id = v_req.requester
      ) then
        perform public.jacos_notify(
          v_req.requester, 'unblock_fulfilled',
          'Unblocked: ' || v_req.title,
          'Playable now at /' || v_upload.username || '/' || v_upload.slug,
          v_upload.artwork_url,
          '/' || v_upload.username || '/' || v_upload.slug, v_upload.username);
      end if;

      perform public.jacos_ping('unblock_requests', jsonb_build_object('fulfilled', v_req.id));
    end if;
  else
    perform public.jacos_notify(
      v_upload.user_id, 'upload_denied',
      'Your song was not accepted',
      coalesce(p_note, 'No reason given.') || ' - ' || v_upload.title,
      v_upload.artwork_url, null, v_actor);

    /* denied is not banned: the request opens again for somebody else */
    if v_req.id is not null and v_req.status = 'claimed' and v_req.fulfilled_upload = p_id then
      update public.jacos_unblock_requests
         set status = 'open', fulfilled_by = null, fulfilled_upload = null
       where id = v_req.id;
      perform public.jacos_notify(
        v_req.requester, 'unblock_cleared',
        'The unblock fell through',
        'The copy of “' || v_req.title || '” that was sent was not accepted, so it is open again — anyone with the file can answer it.',
        null, '/notifications/unblock?id=' || v_req.id::text, v_actor);
      perform public.jacos_ping('unblock_requests', jsonb_build_object('reopened', v_req.id));
    end if;
  end if;

  insert into public.jacos_mod_actions (actor, target, action, detail)
  values (v_actor, v_upload.username, case when p_accept then 'accept' else 'deny' end,
          v_upload.title || coalesce(' - ' || p_note, ''));

  return jsonb_build_object('ok', true);
end;
$fn$;
grant execute on function public.jacos_review_upload(uuid, boolean, text) to authenticated;

create or replace function public.jacos_remove_unblock_request(p_id uuid)
returns jsonb
language plpgsql security definer
set search_path = public
as $fn$
declare
  v_actor text;
  v_request public.jacos_unblock_requests;
begin
  if auth.uid() is null or not public.jacos_is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;

  select username into v_actor from public.jacos_profiles where user_id = auth.uid();

  delete from public.jacos_unblock_requests
   where id = p_id and status in ('open', 'claimed')
   returning * into v_request;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'Request no longer exists or is not active.');
  end if;

  insert into public.jacos_mod_actions (actor, target, action, detail)
  values (v_actor, coalesce(v_request.requester_name, 'unknown'), 'remove_unblock_request',
          v_request.title || ' (' || v_request.id::text || ')');

  perform public.jacos_ping('unblock_requests', jsonb_build_object('removed', v_request.id));
  return jsonb_build_object('ok', true, 'id', v_request.id);
end;
$fn$;
revoke all on function public.jacos_remove_unblock_request(uuid) from public, anon;
grant execute on function public.jacos_remove_unblock_request(uuid) to authenticated;

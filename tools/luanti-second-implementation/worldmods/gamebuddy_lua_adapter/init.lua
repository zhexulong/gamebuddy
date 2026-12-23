local world = core.get_worldpath()
local channel_dir = world .. "/gb_channel"
local state_dir = channel_dir .. "/state"
local inbox_path = channel_dir .. "/inbox.ndjson"
local transcript_path = channel_dir .. "/transcript.ndjson"
local runtime_path = state_dir .. "/lua-adapter.json"
local revision_path = state_dir .. "/world_revision.txt"

core.mkdir(channel_dir)
core.mkdir(state_dir)

local function read_text(path)
  local handle = io.open(path, "r")
  if not handle then return nil end
  local text = handle:read("*a")
  handle:close()
  return text
end

local function write_text(path, text)
  local handle = io.open(path, "w")
  if not handle then return false end
  handle:write(text)
  handle:flush()
  handle:close()
  return true
end

local function append_text(path, text)
  local handle = io.open(path, "a")
  if not handle then return false end
  handle:write(text)
  handle:flush()
  handle:close()
  return true
end

local function safe_code(value, fallback)
  if type(value) == "string" and #value <= 64 and value:match("^[a-z][a-z0-9_]*$") then return value end
  return fallback
end

local function is_int(value)
  return type(value) == "number" and value == math.floor(value) and value == value and value ~= math.huge and value ~= -math.huge
end

local function is_num(value)
  return type(value) == "number" and value == value and value ~= math.huge and value ~= -math.huge
end

local function is_num_pos(pos)
  return type(pos) == "table" and is_num(pos.x) and is_num(pos.y) and is_num(pos.z)
end

local function is_int_pos(pos)
  return type(pos) == "table" and is_int(pos.x) and is_int(pos.y) and is_int(pos.z)
end

local function pos_copy(pos)
  return {x = pos.x, y = pos.y, z = pos.z}
end

local function utf8_char_count(text)
  local count = 0
  local index = 1
  local length = #text
  while index <= length do
    local byte = string.byte(text, index)
    if byte < 0x80 then
      index = index + 1
    elseif byte < 0xE0 then
      index = index + 2
    elseif byte < 0xF0 then
      index = index + 3
    else
      index = index + 4
    end
    count = count + 1
  end
  return count
end

local config_raw = read_text(channel_dir .. "/config.json")
if not config_raw then
  core.log("error", "gamebuddy_lua_adapter_config_missing")
  return
end
local cfg, config_err = core.parse_json(config_raw, nil, true)
if type(cfg) ~= "table" then
  core.log("error", "gamebuddy_lua_adapter_config_invalid:" .. tostring(config_err))
  return
end

local PROTOCOL = cfg.protocol
local PROTOCOL_VERSION = cfg.protocolVersion

local world_revision = 0
do
  local raw = read_text(revision_path)
  if raw then world_revision = tonumber(raw) or 0 end
end

local out_seq = 0
local inbox_offset = 0
local hello_sent = false
local claimed = false
local bound = false
local session_id = nil
local observation_seq = 0
local stopping = false
local stopped_settled = false
local settled_stop_epoch = nil
local actor = nil
local last_welcome_request = nil

local function bump_revision()
  world_revision = world_revision + 1
  write_text(revision_path, tostring(world_revision))
  return world_revision
end

local function now_iso()
  return os.date("!%Y-%m-%dT%H:%M:%SZ")
end

local function next_request_id(kind)
  out_seq = out_seq + 1
  return string.format("evt_lua_%d_%s", out_seq, kind)
end

local function append_transcript(direction, frame)
  local entry = {direction = direction, frame = frame}
  append_text(transcript_path, core.write_json(entry) .. "\n")
end

local function emit(frame)
  append_transcript("adapter->host", frame)
  print(core.write_json(frame))
  io.flush()
end

local function write_runtime(extra)
  local data = {
    adapterPid = nil,
    worldRevision = world_revision,
    sessionId = session_id,
    claimed = claimed,
    bound = bound,
    stopping = stopping,
    stoppedSettled = stopped_settled,
    stopEpoch = settled_stop_epoch,
    engineVersion = core.get_version().string,
    modVersion = cfg.modVersion,
    worldName = world:match("([^/\\]+)$") or world,
    observationSeq = observation_seq,
    finishedAt = now_iso(),
  }
  if type(extra) == "table" then
    for key, value in pairs(extra) do
      data[key] = value
    end
  end
  write_text(runtime_path, core.write_json(data))
end

local function reject_reply(reply_to, code, detail)
  if type(reply_to) ~= "string" or not reply_to:match("^[A-Za-z0-9_.:%-]+$") or #reply_to > 128 then return end
  local text = type(detail) == "string" and #detail > 0 and detail:sub(1, 512) or "adapter error"
  emit({
    protocol = PROTOCOL,
    type = "error",
    requestId = next_request_id("error"),
    replyTo = reply_to,
    payload = {code = safe_code(code, "adapter_error"), detail = text},
  })
end

core.register_entity("gamebuddy_lua_adapter:actor", {
  initial_properties = {
    physical = false,
    collide_with_objects = false,
    visual = "cube",
    visual_size = {x = 0.5, y = 0.5, z = 0.5},
    textures = {"default_dirt.png"},
  },
})

local function observe_node(parameters)
  if not is_int_pos(parameters) then
    return nil, "invalid_parameters", "integer x, y, z parameters required"
  end
  local pos = pos_copy(parameters)
  local node = core.get_node(pos)
  local def = core.registered_nodes[node.name]
  local data = {
    position = pos,
    name = node.name,
    param1 = node.param1 or 0,
    param2 = node.param2 or 0,
    registered = def ~= nil,
    walkable = def ~= nil and def.walkable == true,
    buildable_to = def ~= nil and def.buildable_to == true,
    drawtype = def ~= nil and tostring(def.drawtype) or "unknown",
    stone_group = core.get_item_group(node.name, "stone"),
  }
  return {
    data = data,
    worldRevision = world_revision,
    rendered = string.format("node %s at (%d,%d,%d)", node.name, pos.x, pos.y, pos.z),
  }
end

local function action_place_node(args)
  if type(args) ~= "table" or not is_int_pos(args) or type(args.node) ~= "string" then
    return {ok = false, code = "invalid_arguments", detail = "integer x, y, z and string node required"}
  end
  if core.registered_nodes[args.node] == nil then
    return {ok = false, code = "unknown_node", detail = "unregistered node: " .. args.node}
  end
  local pos = pos_copy(args)
  local before = core.get_node(pos).name
  local set_ok = core.set_node(pos, {name = args.node})
  local after = core.get_node(pos).name
  local satisfied = set_ok == true and after == args.node
  local changed = before ~= after
  local revision = world_revision
  if satisfied and changed then revision = bump_revision() end
  local ok = satisfied and changed
  local code = nil
  if not ok then code = "postcondition_unsatisfied" end
  return {
    ok = true,
    status = ok and "succeeded" or "failed",
    result = {position = pos, before = before, after = after, changed = changed},
    evidence = {
      nativeEvent = "set_node",
      returned = set_ok == true,
      before = before,
      after = after,
      changed = changed,
      worldRevision = revision,
    },
    postcondition = {satisfied = ok},
    worldRevision = revision,
    code = code,
  }
end

local function action_move_entity(args)
  if type(args) ~= "table" or not is_num_pos(args.from) or not is_num_pos(args.to) then
    return {ok = false, code = "invalid_arguments", detail = "numeric from and to positions required"}
  end
  local from = pos_copy(args.from)
  local to = pos_copy(args.to)
  if not actor then actor = core.add_entity(from, "gamebuddy_lua_adapter:actor") end
  if not actor then
    return {ok = false, code = "entity_spawn_failed", detail = "core.add_entity returned nil"}
  end
  if not actor:get_pos() then
    actor = nil
    return {ok = false, code = "entity_invalid", detail = "spawned entity has no position"}
  end
  actor:set_pos(to)
  local actual = actor:get_pos()
  if not actual then
    return {ok = false, code = "entity_move_unverified", detail = "entity position unreadable after set_pos"}
  end
  local actual_pos = {x = actual.x, y = actual.y, z = actual.z}
  local dx = math.abs(actual_pos.x - to.x)
  local dy = math.abs(actual_pos.y - to.y)
  local dz = math.abs(actual_pos.z - to.z)
  local satisfied = dx < 0.001 and dy < 0.001 and dz < 0.001
  local revision = world_revision
  if satisfied then revision = bump_revision() end
  local code = nil
  if not satisfied then code = "postcondition_unsatisfied" end
  return {
    ok = true,
    status = satisfied and "succeeded" or "failed",
    result = {from = from, to = to, actual = actual_pos, entityName = "gamebuddy_lua_adapter:actor"},
    evidence = {
      nativeEvent = "entity_set_pos",
      from = from,
      to = to,
      actual = actual_pos,
      delta = {x = dx, y = dy, z = dz},
      worldRevision = revision,
    },
    postcondition = {satisfied = satisfied},
    worldRevision = revision,
    code = code,
  }
end

local function find_action(action_id, action_version)
  for index = 1, #cfg.actions do
    local descriptor = cfg.actions[index]
    if descriptor.id == action_id and descriptor.version == action_version then return descriptor end
  end
  return nil
end

local function send_hello()
  hello_sent = true
  emit({
    protocol = PROTOCOL,
    type = "hello",
    requestId = next_request_id("hello"),
    payload = {
      adapterId = cfg.integrationId,
      adapterVersion = cfg.adapterVersion,
      protocolVersion = PROTOCOL_VERSION,
      capabilities = cfg.capabilities,
      observationKinds = cfg.observationKinds,
    },
  })
end

local function send_claim(welcome_request)
  local engine_version = core.get_version().string
  if engine_version ~= cfg.gameVersion then
    reject_reply(
      welcome_request,
      "game_version_mismatch",
      "expected " .. tostring(engine_version) .. " got " .. tostring(cfg.gameVersion)
    )
    return false
  end
  if type(cfg.integrationId) ~= "string" or #cfg.integrationId == 0 or #cfg.integrationId > 100
    or not cfg.integrationId:match("^[A-Za-z0-9_.:%-]+$") then
    reject_reply(welcome_request, "invalid_claim", "integrationId must match the opaque id grammar")
    return false
  end
  claimed = true
  emit({
    protocol = PROTOCOL,
    type = "session.claim",
    requestId = next_request_id("claim"),
    payload = {
      integrationId = cfg.integrationId,
      saveId = cfg.saveId,
      worldId = cfg.worldId,
      playerId = cfg.playerId,
      gameVersion = cfg.gameVersion,
      modVersion = cfg.modVersion,
    },
  })
  return true
end

local function send_catalog()
  emit({
    protocol = PROTOCOL,
    type = "catalog.publish",
    requestId = next_request_id("catalog"),
    sessionId = session_id,
    seq = 1,
    payload = {
      catalogRevision = 1,
      actions = cfg.actions,
      limits = cfg.limits,
    },
  })
end

local function handle_welcome(message)
  if claimed then return end
  send_claim(message.requestId)
end

local function handle_bind(message)
  if bound then
    reject_reply(message.requestId, "session_already_bound", "adapter already bound a session")
    return
  end
  local requested_session = message.payload.sessionId
  if type(requested_session) ~= "string" or #requested_session == 0 or #requested_session > 128
    or not requested_session:match("^[A-Za-z0-9_.:%-]+$") then
    reject_reply(message.requestId, "invalid_session", "sessionId must match the opaque id grammar")
    return
  end
  session_id = requested_session
  bound = true
  send_catalog()
end

local function handle_observation_query(message)
  if not bound or message.sessionId ~= session_id then
    reject_reply(message.requestId, "session_not_bound", "observation.query requires the bound session")
    return
  end
  local payload = message.payload
  if payload.kind ~= "world_node" then
    reject_reply(message.requestId, "unsupported_observation_kind", "supported kind: world_node")
    return
  end
  local observed, error_code, error_detail = observe_node(payload.parameters)
  if not observed then
    reject_reply(message.requestId, safe_code(error_code, "observation_failed"), error_detail or "observation failed")
    return
  end
  emit({
    protocol = PROTOCOL,
    type = "observation.result",
    requestId = next_request_id("observation_result"),
    replyTo = message.requestId,
    payload = {
      queryId = payload.queryId,
      kind = payload.kind,
      worldRevision = observed.worldRevision,
      observedAt = now_iso(),
      data = observed.data,
      rendered = observed.rendered,
    },
  })
end

local function emit_receipt(message, fields)
  local payload = message.payload
  local receipt_payload = {
    actionId = payload.actionId,
    actionVersion = payload.actionVersion,
    catalogRevision = payload.catalogRevision,
    actionIdempotencyKey = payload.actionIdempotencyKey,
    status = fields.status,
    worldRevision = fields.worldRevision ~= nil and fields.worldRevision or world_revision,
  }
  if payload.programContext ~= nil then receipt_payload.programContext = payload.programContext end
  if fields.result ~= nil then receipt_payload.result = fields.result end
  if fields.evidence ~= nil then receipt_payload.evidence = fields.evidence end
  if fields.postcondition ~= nil then receipt_payload.postcondition = fields.postcondition end
  if fields.code ~= nil then receipt_payload.code = safe_code(fields.code, "action_failed") end
  emit({
    protocol = PROTOCOL,
    type = "action.receipt",
    requestId = next_request_id("action_receipt"),
    replyTo = message.requestId,
    payload = receipt_payload,
  })
end

local function emit_observation_event(pos)
  local observed = observe_node(pos)
  if not observed then return end
  observation_seq = observation_seq + 1
  emit({
    protocol = PROTOCOL,
    type = "observation",
    requestId = next_request_id("observation"),
    sessionId = session_id,
    seq = observation_seq,
    payload = {
      kind = "world_node",
      worldRevision = observed.worldRevision,
      observedAt = now_iso(),
      data = observed.data,
      rendered = observed.rendered,
    },
  })
end

local function handle_action_execute(message)
  if not bound or message.sessionId ~= session_id then
    emit_receipt(message, {status = "rejected", code = "session_not_bound"})
    return
  end
  local payload = message.payload
  local descriptor = find_action(payload.actionId, payload.actionVersion)
  if not descriptor then
    emit_receipt(message, {status = "rejected", code = "action_not_published"})
    return
  end
  local action
  if payload.actionId == "place_node" then
    action = action_place_node(payload.arguments)
  elseif payload.actionId == "move_entity" then
    action = action_move_entity(payload.arguments)
  else
    emit_receipt(message, {status = "rejected", code = "action_not_published"})
    return
  end
  if not action.ok then
    emit_receipt(message, {status = "failed", code = safe_code(action.code, "action_failed")})
    return
  end
  emit_receipt(message, {
    status = action.status,
    result = action.result,
    evidence = action.evidence,
    postcondition = action.postcondition,
    worldRevision = action.worldRevision,
    code = action.code,
  })
  if payload.actionId == "place_node" and action.status == "succeeded" then
    local args = payload.arguments
    emit_observation_event({x = args.x, y = args.y, z = args.z})
  end
end

local function handle_speech_deliver(message)
  if not bound or message.sessionId ~= session_id then
    reject_reply(message.requestId, "session_not_bound", "speech.deliver requires the bound session")
    return
  end
  local payload = message.payload
  if type(payload.text) ~= "string" or #payload.text == 0 then
    reject_reply(message.requestId, "invalid_speech", "non-empty text required")
    return
  end
  core.chat_send_all(payload.text)
  emit({
    protocol = PROTOCOL,
    type = "speech.delivered",
    requestId = next_request_id("speech_delivered"),
    replyTo = message.requestId,
    payload = {
      deliveryId = payload.deliveryId,
      status = "delivered",
      deliveredChars = utf8_char_count(payload.text),
      renderedAs = "chat",
    },
  })
end

local function handle_stop(message)
  if stopping then
    reject_reply(message.requestId, "stop_already_requested", "stop is already in progress")
    return
  end
  stopping = true
  local payload = message.payload
  local stop_epoch = is_int(payload.stopEpoch) and payload.stopEpoch >= 0 and payload.stopEpoch or 0
  stopped_settled = true
  settled_stop_epoch = stop_epoch
  emit({
    protocol = PROTOCOL,
    type = "stop.settled",
    requestId = next_request_id("stop_settled"),
    replyTo = message.requestId,
    payload = {stopEpoch = stop_epoch, status = "cancelled"},
  })
  write_runtime({stoppedSettled = true, stopEpoch = stop_epoch, stopReason = tostring(payload.reason)})
  core.request_shutdown()
end

local function handle_frame(message)
  append_transcript("host->adapter", message)
  local message_type = message.type
  if message_type == "welcome" then
    handle_welcome(message)
  elseif message_type == "session.bind" then
    handle_bind(message)
  elseif message_type == "observation.query" then
    handle_observation_query(message)
  elseif message_type == "action.execute" then
    handle_action_execute(message)
  elseif message_type == "speech.deliver" then
    handle_speech_deliver(message)
  elseif message_type == "session.stop" then
    handle_stop(message)
  else
    reject_reply(message.requestId, "unsupported_message", "adapter does not handle " .. tostring(message_type))
  end
end

local function read_new_lines(path, offset)
  local handle = io.open(path, "rb")
  if not handle then return {}, offset end
  local size = handle:seek("end")
  if size <= offset then
    handle:close()
    return {}, offset
  end
  handle:seek("set", offset)
  local chunk = handle:read("*a") or ""
  handle:close()
  local lines = {}
  local consumed = offset
  local cursor = 1
  while true do
    local newline_at = string.find(chunk, "\n", cursor, true)
    if not newline_at then break end
    local line = string.sub(chunk, cursor, newline_at - 1)
    if #line > 0 and string.sub(line, -1) == "\r" then line = string.sub(line, 1, -2) end
    if #line > 0 then lines[#lines + 1] = line end
    consumed = offset + newline_at
    cursor = newline_at + 1
  end
  return lines, consumed
end

local step_started = false
core.register_globalstep(function()
  if stopping then return end
  if not step_started then
    step_started = true
    send_hello()
  end
  local lines, new_offset = read_new_lines(inbox_path, inbox_offset)
  inbox_offset = new_offset
  for index = 1, #lines do
    if stopping then break end
    local message, parse_err = core.parse_json(lines[index], nil, true)
    if type(message) == "table" and type(message.type) == "string" then
      handle_frame(message)
    else
      core.log("error", "gamebuddy_lua_adapter_invalid_frame:" .. tostring(parse_err))
    end
  end
  write_runtime()
end)

if read_text(channel_dir .. "/transcript.ndjson") then
  write_text(channel_dir .. "/transcript.ndjson", "")
end
write_runtime()

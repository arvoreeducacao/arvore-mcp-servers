data "aws_caller_identity" "current" {}

data "aws_partition" "current" {}

data "aws_region" "current" {}

data "aws_secretsmanager_secret" "ai_key" {
  arn  = startswith(var.ai_key_secret_id, "arn:") ? var.ai_key_secret_id : null
  name = startswith(var.ai_key_secret_id, "arn:") ? null : var.ai_key_secret_id
}

locals {
  account_id    = data.aws_caller_identity.current.account_id
  partition     = data.aws_partition.current.partition
  region        = data.aws_region.current.region
  dns_suffix    = data.aws_partition.current.dns_suffix
  function_name = "${var.name}-reviewer"
  bucket_arn    = "arn:${local.partition}:s3:::${var.name}"
  person_folder = "$${aws:PrincipalTag/${var.people.user_tag}}"

  people       = var.people.role_arn_patterns
  writers      = concat(local.people, keys(var.robots))
  team_readers = concat(local.writers, var.readers)
}

resource "aws_iam_role" "reviewer" {
  name = local.function_name
  tags = var.tags

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

data "aws_iam_policy_document" "key" {
  statement {
    sid       = "ManageTheKey"
    actions   = ["kms:*"]
    resources = ["*"]

    principals {
      type        = "AWS"
      identifiers = ["arn:${local.partition}:iam::${local.account_id}:root"]
    }
  }

  dynamic "statement" {
    for_each = [
      for grant in [
        { sid = "ReadAndWriteThroughS3", roles = local.writers, actions = ["kms:Decrypt", "kms:GenerateDataKey"] },
        { sid = "ReadThroughS3", roles = var.readers, actions = ["kms:Decrypt"] },
      ] : grant if length(grant.roles) > 0
    ]

    content {
      sid       = statement.value.sid
      actions   = statement.value.actions
      resources = ["*"]

      principals {
        type        = "*"
        identifiers = ["*"]
      }

      condition {
        test     = "ArnLike"
        variable = "aws:PrincipalArn"
        values   = statement.value.roles
      }

      condition {
        test     = "StringEquals"
        variable = "aws:PrincipalAccount"
        values   = [local.account_id]
      }

      condition {
        test     = "StringEquals"
        variable = "kms:ViaService"
        values   = ["s3.${local.region}.${local.dns_suffix}"]
      }
    }
  }
}

resource "aws_kms_key" "memory" {
  description             = "Team memory drawer ${var.name}"
  enable_key_rotation     = true
  deletion_window_in_days = 30
  policy                  = data.aws_iam_policy_document.key.json
  tags                    = var.tags
}

resource "aws_kms_alias" "memory" {
  name          = "alias/${var.name}"
  target_key_id = aws_kms_key.memory.key_id
}

resource "aws_s3_bucket" "memory" {
  bucket = var.name
  tags   = var.tags
}

resource "aws_s3_bucket_ownership_controls" "memory" {
  bucket = aws_s3_bucket.memory.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "memory" {
  bucket                  = aws_s3_bucket.memory.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_versioning" "memory" {
  bucket = aws_s3_bucket.memory.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "memory" {
  bucket = aws_s3_bucket.memory.id

  rule {
    bucket_key_enabled = true

    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.memory.arn
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "memory" {
  bucket     = aws_s3_bucket.memory.id
  depends_on = [aws_s3_bucket_versioning.memory]

  rule {
    id     = "forget-requests"
    status = "Enabled"

    filter {
      prefix = "incoming/"
    }

    expiration {
      days = 30
    }

    noncurrent_version_expiration {
      noncurrent_days = 1
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 1
    }
  }

  rule {
    id     = "forget-old-outcome-versions"
    status = "Enabled"

    filter {
      prefix = "outcomes/"
    }

    noncurrent_version_expiration {
      noncurrent_days = 30
    }
  }
}

data "aws_iam_policy_document" "bucket" {
  statement {
    sid       = "TlsOnly"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [local.bucket_arn, "${local.bucket_arn}/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }

  statement {
    sid         = "OnlyTheReviewerChangesTeamAndOutcomes"
    effect      = "Deny"
    not_actions = ["s3:Get*", "s3:ListMultipartUploadParts"]
    resources   = ["${local.bucket_arn}/team/*", "${local.bucket_arn}/outcomes/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "ArnNotEquals"
      variable = "aws:PrincipalArn"
      values   = [aws_iam_role.reviewer.arn]
    }
  }

  statement {
    sid         = "OnlyTheReviewerReadsOrRemovesRequests"
    effect      = "Deny"
    not_actions = ["s3:PutObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"]
    resources   = ["${local.bucket_arn}/incoming/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    condition {
      test     = "ArnNotEquals"
      variable = "aws:PrincipalArn"
      values   = [aws_iam_role.reviewer.arn]
    }
  }

  statement {
    sid       = "OnlyListedRolesSendRequests"
    effect    = "Deny"
    actions   = ["s3:PutObject"]
    resources = ["${local.bucket_arn}/incoming/*"]

    principals {
      type        = "*"
      identifiers = ["*"]
    }

    dynamic "condition" {
      for_each = length(local.writers) > 0 ? [local.writers] : []

      content {
        test     = "ArnNotLike"
        variable = "aws:PrincipalArn"
        values   = condition.value
      }
    }
  }

  dynamic "statement" {
    for_each = length(local.people) > 0 ? [local.people] : []

    content {
      sid           = "PeopleWriteOnlyInTheirOwnFolder"
      effect        = "Deny"
      actions       = ["s3:PutObject"]
      not_resources = ["${local.bucket_arn}/incoming/${local.person_folder}/*"]

      principals {
        type        = "*"
        identifiers = ["*"]
      }

      condition {
        test     = "ArnLike"
        variable = "aws:PrincipalArn"
        values   = statement.value
      }
    }
  }

  dynamic "statement" {
    for_each = length(local.people) > 0 ? [local.people] : []

    content {
      sid       = "PeopleNeedTheUserTag"
      effect    = "Deny"
      actions   = ["s3:PutObject"]
      resources = ["${local.bucket_arn}/incoming/*"]

      principals {
        type        = "*"
        identifiers = ["*"]
      }

      condition {
        test     = "ArnLike"
        variable = "aws:PrincipalArn"
        values   = statement.value
      }

      condition {
        test     = "Null"
        variable = "aws:PrincipalTag/${var.people.user_tag}"
        values   = ["true"]
      }
    }
  }

  dynamic "statement" {
    for_each = var.robots

    content {
      effect        = "Deny"
      actions       = ["s3:PutObject"]
      not_resources = ["${local.bucket_arn}/incoming/${statement.value}/*"]

      principals {
        type        = "*"
        identifiers = ["*"]
      }

      condition {
        test     = "ArnEquals"
        variable = "aws:PrincipalArn"
        values   = [statement.key]
      }
    }
  }

  dynamic "statement" {
    for_each = [
      for grant in concat(
        [
          { roles = local.team_readers, actions = ["s3:GetObject"], resource = "${local.bucket_arn}/team/*", prefix = null },
          { roles = local.team_readers, actions = ["s3:ListBucket"], resource = local.bucket_arn, prefix = "team/*" },
          { roles = local.people, actions = ["s3:PutObject"], resource = "${local.bucket_arn}/incoming/${local.person_folder}/*", prefix = null },
          { roles = local.people, actions = ["s3:GetObject"], resource = "${local.bucket_arn}/outcomes/${local.person_folder}/*", prefix = null },
        ],
        [
          for arn, author in var.robots :
          { roles = [arn], actions = ["s3:PutObject"], resource = "${local.bucket_arn}/incoming/${author}/*", prefix = null }
        ],
        [
          for arn, author in var.robots :
          { roles = [arn], actions = ["s3:GetObject"], resource = "${local.bucket_arn}/outcomes/${author}/*", prefix = null }
        ],
      ) : grant if length(grant.roles) > 0
    ]

    content {
      actions   = statement.value.actions
      resources = [statement.value.resource]

      principals {
        type        = "*"
        identifiers = ["*"]
      }

      condition {
        test     = "ArnLike"
        variable = "aws:PrincipalArn"
        values   = statement.value.roles
      }

      condition {
        test     = "StringEquals"
        variable = "aws:PrincipalAccount"
        values   = [local.account_id]
      }

      dynamic "condition" {
        for_each = statement.value.prefix == null ? [] : [statement.value.prefix]

        content {
          test     = "StringLike"
          variable = "s3:prefix"
          values   = [condition.value]
        }
      }
    }
  }
}

resource "aws_s3_bucket_policy" "memory" {
  bucket     = aws_s3_bucket.memory.id
  policy     = data.aws_iam_policy_document.bucket.json
  depends_on = [aws_s3_bucket_public_access_block.memory]
}

resource "aws_sqs_queue" "failures" {
  name                      = "${local.function_name}-failures"
  message_retention_seconds = 1209600
  sqs_managed_sse_enabled   = true
  tags                      = var.tags
}

resource "aws_cloudwatch_log_group" "reviewer" {
  name              = "/aws/lambda/${local.function_name}"
  retention_in_days = 30
  tags              = var.tags
}

data "aws_iam_policy_document" "reviewer" {
  statement {
    actions = ["s3:GetObject", "s3:DeleteObject"]
    resources = [
      "${local.bucket_arn}/team/*",
      "${local.bucket_arn}/incoming/*",
      "${local.bucket_arn}/outcomes/*",
    ]
  }

  statement {
    actions   = ["s3:GetObjectVersion"]
    resources = ["${local.bucket_arn}/team/*"]
  }

  statement {
    actions   = ["s3:PutObject"]
    resources = ["${local.bucket_arn}/team/*", "${local.bucket_arn}/outcomes/*"]
  }

  statement {
    actions   = ["s3:ListBucket"]
    resources = [local.bucket_arn]
  }

  statement {
    actions   = ["kms:Decrypt", "kms:GenerateDataKey"]
    resources = [aws_kms_key.memory.arn]
  }

  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [data.aws_secretsmanager_secret.ai_key.arn]
  }

  statement {
    actions   = ["kms:Decrypt"]
    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "kms:ViaService"
      values   = ["secretsmanager.${local.region}.${local.dns_suffix}"]
    }

    condition {
      test     = "StringEquals"
      variable = "kms:EncryptionContext:SecretARN"
      values   = [data.aws_secretsmanager_secret.ai_key.arn]
    }
  }

  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.reviewer.arn}:*"]
  }

  statement {
    actions   = ["sqs:SendMessage"]
    resources = [aws_sqs_queue.failures.arn]
  }
}

resource "aws_iam_role_policy" "reviewer" {
  name   = local.function_name
  role   = aws_iam_role.reviewer.id
  policy = data.aws_iam_policy_document.reviewer.json
}

data "archive_file" "reviewer" {
  type        = "zip"
  source_file = "${path.module}/reviewer.mjs"
  output_path = "${path.module}/.build/reviewer.zip"
}

resource "aws_lambda_function" "reviewer" {
  function_name                  = local.function_name
  role                           = aws_iam_role.reviewer.arn
  runtime                        = "nodejs22.x"
  architectures                  = ["arm64"]
  handler                        = "reviewer.handler"
  filename                       = data.archive_file.reviewer.output_path
  source_code_hash               = data.archive_file.reviewer.output_base64sha256
  timeout                        = 120
  memory_size                    = 256
  reserved_concurrent_executions = 1
  tags                           = var.tags

  environment {
    variables = {
      MEMORY_BUCKET    = aws_s3_bucket.memory.id
      AI_ENDPOINT_URL  = var.ai_endpoint_url
      AI_MODEL         = var.model
      AI_KEY_SECRET_ID = data.aws_secretsmanager_secret.ai_key.arn
    }
  }

  depends_on = [aws_iam_role_policy.reviewer, aws_cloudwatch_log_group.reviewer]
}

resource "aws_lambda_function_event_invoke_config" "reviewer" {
  function_name                = aws_lambda_function.reviewer.function_name
  maximum_retry_attempts       = 2
  maximum_event_age_in_seconds = 21600

  destination_config {
    on_failure {
      destination = aws_sqs_queue.failures.arn
    }
  }

  depends_on = [aws_iam_role_policy.reviewer]
}

resource "aws_lambda_permission" "bucket" {
  statement_id   = "AllowBucketNotifications"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.reviewer.function_name
  principal      = "s3.amazonaws.com"
  source_arn     = aws_s3_bucket.memory.arn
  source_account = local.account_id
}

resource "aws_s3_bucket_notification" "requests" {
  bucket = aws_s3_bucket.memory.id

  lambda_function {
    lambda_function_arn = aws_lambda_function.reviewer.arn
    events              = ["s3:ObjectCreated:*"]
    filter_prefix       = "incoming/"
    filter_suffix       = ".json"
  }

  depends_on = [
    aws_lambda_permission.bucket,
    aws_lambda_function_event_invoke_config.reviewer,
    aws_s3_bucket_policy.memory,
  ]
}

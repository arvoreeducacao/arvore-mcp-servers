variable "name" {
  description = "Name of the bucket and prefix of the other resources. It must be a free S3 bucket name."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$", var.name))
    error_message = "name must be 3 to 48 lowercase letters, digits or dashes."
  }
}

variable "ai_endpoint_url" {
  description = "Base URL of an OpenAI-compatible API, such as https://api.example.com/v1. The reviewer calls /chat/completions under it."
  type        = string

  validation {
    condition     = startswith(var.ai_endpoint_url, "https://")
    error_message = "ai_endpoint_url must start with https://."
  }
}

variable "model" {
  description = "Model the reviewer asks for at the endpoint."
  type        = string

  validation {
    condition     = length(trimspace(var.model)) > 0
    error_message = "model must not be empty."
  }
}

variable "ai_key_secret_id" {
  description = "Name or ARN of the Secrets Manager secret whose whole value is the API key of the endpoint."
  type        = string
}

variable "people" {
  description = "Roles that people use to read and write, as ARN patterns, and the session tag that holds the user name."
  type = object({
    role_arn_patterns = list(string)
    user_tag          = string
  })

  validation {
    condition = alltrue([
      for pattern in var.people.role_arn_patterns :
      can(regex("^arn:aws[a-z-]*:iam::[0-9]{12}:role/", pattern)) && !can(regex(":role/[*?/]*$", pattern))
    ])
    error_message = "every pattern must be a role ARN with a fixed account and a role part that is more than wildcards."
  }

  validation {
    condition     = can(regex("^[A-Za-z0-9_.:=+@-]{1,128}$", var.people.user_tag))
    error_message = "user_tag must be a tag key."
  }
}

variable "readers" {
  description = "Role ARNs, or ARN patterns, that only read the team drawer."
  type        = list(string)
  default     = []

  validation {
    condition = alltrue([
      for pattern in var.readers :
      can(regex("^arn:aws[a-z-]*:iam::[0-9]{12}:role/", pattern)) && !can(regex(":role/[*?/]*$", pattern))
    ])
    error_message = "every reader must be a role ARN with a fixed account and a role part that is more than wildcards."
  }
}

variable "robots" {
  description = "Exact role ARN of each robot, mapped to the author name it writes as."
  type        = map(string)
  default     = {}

  validation {
    condition = alltrue([
      for arn in keys(var.robots) : can(regex("^arn:aws[a-z-]*:iam::[0-9]{12}:role/[A-Za-z0-9+=,.@_/-]+$", arn))
    ])
    error_message = "every robot key must be an exact role ARN, without wildcards."
  }

  validation {
    condition = alltrue([
      for author in values(var.robots) :
      can(regex("^[A-Za-z0-9_+=,.@-]{1,64}$", author)) && !contains([".", ".."], author)
    ])
    error_message = "every robot author name must be 1 to 64 letters, digits or _+=,.@- characters."
  }
}

variable "tags" {
  description = "Tags set on every resource that accepts them."
  type        = map(string)
  default     = {}
}

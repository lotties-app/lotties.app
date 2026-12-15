using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Lotties.Infrastructure.Persistence.DataMigrations
{
    /// <inheritdoc />
    public partial class AddPredictionVerdicts : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<double>(
                name: "actual_amount_ml",
                schema: "lotties",
                table: "prediction_outcomes",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "amount_error_ml",
                schema: "lotties",
                table: "prediction_outcomes",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "amount_high_ml",
                schema: "lotties",
                table: "prediction_outcomes",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "amount_low_ml",
                schema: "lotties",
                table: "prediction_outcomes",
                type: "double precision",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "amount_verdict",
                schema: "lotties",
                table: "prediction_outcomes",
                type: "character varying(16)",
                maxLength: 16,
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "earliest_next_start",
                schema: "lotties",
                table: "prediction_outcomes",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<DateTimeOffset>(
                name: "latest_next_start",
                schema: "lotties",
                table: "prediction_outcomes",
                type: "timestamp with time zone",
                nullable: true);

            migrationBuilder.AddColumn<string>(
                name: "verdict",
                schema: "lotties",
                table: "prediction_outcomes",
                type: "character varying(16)",
                maxLength: 16,
                nullable: true);

            migrationBuilder.AddColumn<double>(
                name: "window_error_minutes",
                schema: "lotties",
                table: "prediction_outcomes",
                type: "double precision",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "actual_amount_ml",
                schema: "lotties",
                table: "prediction_outcomes");

            migrationBuilder.DropColumn(
                name: "amount_error_ml",
                schema: "lotties",
                table: "prediction_outcomes");

            migrationBuilder.DropColumn(
                name: "amount_high_ml",
                schema: "lotties",
                table: "prediction_outcomes");

            migrationBuilder.DropColumn(
                name: "amount_low_ml",
                schema: "lotties",
                table: "prediction_outcomes");

            migrationBuilder.DropColumn(
                name: "amount_verdict",
                schema: "lotties",
                table: "prediction_outcomes");

            migrationBuilder.DropColumn(
                name: "earliest_next_start",
                schema: "lotties",
                table: "prediction_outcomes");

            migrationBuilder.DropColumn(
                name: "latest_next_start",
                schema: "lotties",
                table: "prediction_outcomes");

            migrationBuilder.DropColumn(
                name: "verdict",
                schema: "lotties",
                table: "prediction_outcomes");

            migrationBuilder.DropColumn(
                name: "window_error_minutes",
                schema: "lotties",
                table: "prediction_outcomes");
        }
    }
}
